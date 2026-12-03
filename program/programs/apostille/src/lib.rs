//! Apostille (`apostille`): an AI-call notary on Solana.
//!
//! A notary (an enclave key, or a labelled Grade B server key) answers every proxied AI call with an APOSTILLE-1 receipt and a signed
//! promise of its place in the log, then posts each batch's RFC 6962 Merkle root here (`post_batch`). Witnesses fetch every batch and
//! cosign it with a sample leaf derived from the root (`cosign`), earning from the witness pool. Batch roots fold into epochs
//! (`fold_epoch`) so a receipt of any age verifies in one or two hops. Anyone proves a notary's lie fully on chain (Ed25519 precompile +
//! sha256): a promised leaf missing from its batch (`prove_omission`), a batch later than promised (`prove_late`), two heads for one
//! batch (`prove_equivocation`); the notary is faulted and the prover paid from the Fidelity Fund. Any program checks a receipt by CPI
//! (`verify`, read-only, return data). Callers prepay tabs; an active notary settles the metered calls (`settle`) inside per-tab caps,
//! split ops / witnesses / Fidelity Fund / treasury; holders of 1,000,000 $APOSTILLE call free within a daily quota.
//! The bytes, accounts and rules: CONTRACT.md.

use anchor_lang::prelude::*;
use anchor_lang::system_program;

pub mod bytes;
pub mod errors;
pub mod ext;
pub mod log;
pub mod state;

use bytes::*;
use errors::ApostilleError as E;
use state::*;

declare_id!("3JxefZgJaz6XTuzcZ9qvBQbBnBDTVWsebvtgANr9cuym");

fn now() -> Result<u64> {
    Ok(Clock::get()?.slot)
}

/// Lamports a pool can pay out: above rent and not owed to anyone.
fn free_of(pool: &Account<Pool>) -> Result<u64> {
    Ok(ext::above_rent(&pool.to_account_info())?.saturating_sub(pool.owed))
}

fn mul_bps(x: u64, bps: u64) -> u64 {
    ((x as u128 * bps as u128) / BPS as u128) as u64
}

/// The fee split of a settled amount (CONTRACT §8): ops (to the settling notary: its bond, then its ops earnings), witnesses and the
/// Fidelity Fund rounded down, the treasury takes the rest.
pub fn split(amount: u64, p: &Params) -> [u64; 4] {
    let ops = mul_bps(amount, p.ops_bps as u64);
    let wit = mul_bps(amount, p.witness_bps as u64);
    let fid = mul_bps(amount, p.fidelity_bps as u64);
    [ops, wit, fid, amount - ops - wit - fid]
}

/// AP-14 / AP-24: the notary is faulted from `seq` on (a later proof of an earlier seq lowers `fault_seq`). Its bond and unwithdrawn
/// ops earnings move into the Fidelity Fund, then the bounty min(fault_cap, fund * fault_bps, forfeited) is paid from the fund: the
/// fund never shrinks on a fault, and a notary with nothing forfeited yields no bounty.
fn fault<'info>(
    config: &mut Config,
    notary: &mut Account<'info, Notary>,
    fidelity: &mut Account<'info, Pool>,
    prover: &Pubkey,
    recipient: &AccountInfo<'info>,
    kind: u8,
    seq: u64,
) -> Result<()> {
    let slot = now()?;
    let first = notary.status != N_FAULTED;
    if first || seq < notary.fault_seq {
        notary.fault_kind = kind;
        notary.fault_seq = seq;
    }
    if first {
        notary.status = N_FAULTED;
        notary.fault_slot = slot;
    }
    let fund_before = free_of(fidelity)?;
    let forfeited = notary.bond + notary.ops_earned;
    notary.bond = 0;
    notary.ops_earned = 0;
    ext::shift(&notary.to_account_info(), &fidelity.to_account_info(), forfeited)?;
    fidelity.inflow += forfeited;
    let bounty = config.params.fault_cap.min(mul_bps(fund_before, config.params.fault_bps as u64)).min(forfeited);
    ext::shift(&fidelity.to_account_info(), recipient, bounty)?;
    fidelity.outflow += bounty;
    config.counters.faults += 1;
    config.counters.bonds_forfeited += forfeited;
    config.counters.bounties_paid += bounty;
    emit!(FaultProven { notary: notary.key, kind, seq, prover: *prover, recipient: recipient.key(), forfeited, bounty });
    Ok(())
}

/// A notary that has posted (active, retired) or is faulted at a later seq than this proof's (AP-24: proofs stay open).
/// Batch `seq` of a notary as the chain holds it: from the ring, or (FZ-10) through its folded epoch with `old` shown. Returns
/// None when the batch is not on chain (never posted).
fn batch_on_chain(n: &Notary, log_info: &AccountInfo, epoch: Option<&Account<Epoch>>, seq: u64, old: Option<OldBatch>) -> Result<Option<log::Entry>> {
    if seq >= n.next_seq {
        return Ok(None);
    }
    log::check(log_info, &n.key)?;
    if let Some(e) = log::find(&log_info.try_borrow_data()?, seq) {
        return Ok(Some(e));
    }
    let ep = epoch.ok_or(E::NeedEpoch)?;
    let o = old.ok_or(E::NeedEpoch)?;
    require!(ep.notary == n.key && ep.n == seq / n.epoch_batches as u64, E::WrongEpoch);
    let bl = batch_leaf(seq, o.size, &o.root, o.posted_slot, o.cosigns, &o.signers_hash);
    require!(root_from_proof(seq - ep.first_seq, ep.count as u64, &bl, &o.path) == Some(ep.root), E::BadProof);
    Ok(Some(log::Entry { seq, root: o.root, size: o.size, cosigns: o.cosigns, posted: true, posted_slot: o.posted_slot, signers_hash: o.signers_hash, bond_sum: 0 }))
}

fn faultable(n: &Notary, seq: u64) -> Result<()> {
    if n.status == N_FAULTED {
        require!(seq < n.fault_seq, E::AlreadyFaulted);
        return Ok(());
    }
    require!(n.status == N_ACTIVE || n.status == N_RETIRED, E::NotaryState);
    Ok(())
}

#[program]
pub mod apostille {
    use super::*;

    /* ---------------- governance ---------------- */

    /// The program's upgrade authority makes the config (launch parameters, CONTRACT §2) and the four pools; it becomes admin and dev.
    /// `domain`: the cluster's genesis hash (A2-09: every signed message carries it, so none counts on another cluster).
    pub fn init_config(ctx: Context<InitConfig>, domain: [u8; 32]) -> Result<()> {
        let auth = ext::upgrade_authority(&ctx.accounts.program_data, &crate::ID)?;
        require!(auth == Some(ctx.accounts.admin.key()), E::NotUpgradeAuthority);
        let c = &mut ctx.accounts.config;
        c.admin = ctx.accounts.admin.key();
        c.dev = ctx.accounts.admin.key();
        c.domain = domain;
        c.params = Params::launch();
        c.params.check()?;
        c.bump = ctx.bumps.config;
        c.genesis_required = true;
        c.pool_bumps = [ctx.bumps.witness_pool, ctx.bumps.fidelity, ctx.bumps.treasury];
        for (p, k, b) in [
            (&mut ctx.accounts.witness_pool, POOL_WITNESS, ctx.bumps.witness_pool),
            (&mut ctx.accounts.fidelity, POOL_FIDELITY, ctx.bumps.fidelity),
            (&mut ctx.accounts.treasury, POOL_TREASURY, ctx.bumps.treasury),
        ] {
            p.kind = k;
            p.bump = b;
        }
        emit!(ConfigInit { admin: c.admin, dev: c.dev });
        Ok(())
    }

    /// New parameters inside the hard caps. A tab keeps its fee from its opening (a cut reaches it, a rise does not); a notary keeps
    /// its epoch length and merge window from its proposal.
    pub fn set_params(ctx: Context<AdminOnly>, params: Params) -> Result<()> {
        params.check()?;
        ctx.accounts.config.params = params;
        emit!(ParamsSet { params });
        Ok(())
    }

    /// bit 0: no new tab or top-up; bit 1: no new witness. Settles, closes, cosigns, faults and verify never pause.
    pub fn set_paused(ctx: Context<AdminOnly>, paused: u8) -> Result<()> {
        require!(paused <= (PAUSE_TABS | PAUSE_WITNESSES), E::BadParams);
        require!(!ctx.accounts.config.closing, E::Closing);
        ctx.accounts.config.paused = paused;
        Ok(())
    }

    pub fn set_dev(ctx: Context<AdminOnly>, dev: Pubkey) -> Result<()> {
        ctx.accounts.config.dev = dev;
        Ok(())
    }

    /// $APOSTILLE for the holder exemption; once.
    pub fn set_root_mint(ctx: Context<SetRootMint>) -> Result<()> {
        let c = &mut ctx.accounts.config;
        require!(c.root_mint == Pubkey::default(), E::RootMintSet);
        c.root_decimals = ext::mint_decimals(&ctx.accounts.mint).ok_or(E::BadMint)?;
        c.root_mint = ctx.accounts.mint.key();
        Ok(())
    }

    /// A reproducible enclave build, active after `measurement_delay` (public notice).
    pub fn propose_measurement(ctx: Context<ProposeMeasurement>, digest: [u8; 32], platform: u8, source_commit: [u8; 20], build_hash: [u8; 32]) -> Result<()> {
        require!(!ctx.accounts.config.closing, E::Closing);
        require!(platform == 1 || platform == 2, E::BadParams);
        let slot = now()?;
        let c = &mut ctx.accounts.config;
        let m = &mut ctx.accounts.measurement;
        m.digest = digest;
        m.platform = platform;
        m.source_commit = source_commit;
        m.build_hash = build_hash;
        m.proposed_slot = slot;
        m.active_after_slot = slot + c.params.measurement_delay;
        m.status = M_PROPOSED;
        m.payer = ctx.accounts.admin.key();
        m.bump = ctx.bumps.measurement;
        c.live.measurements += 1;
        emit!(MeasurementEvent { digest, action: 0, platform, active_after_slot: m.active_after_slot });
        Ok(())
    }

    /// Permissionless once the notice has passed.
    pub fn activate_measurement(ctx: Context<MeasurementCrank>) -> Result<()> {
        let m = &mut ctx.accounts.measurement;
        require!(m.status == M_PROPOSED, E::MeasurementState);
        require!(now()? >= m.active_after_slot, E::TooEarly);
        m.status = M_ACTIVE;
        emit!(MeasurementEvent { digest: m.digest, action: 1, platform: m.platform, active_after_slot: m.active_after_slot });
        Ok(())
    }

    pub fn retire_measurement(ctx: Context<AdminMeasurement>) -> Result<()> {
        let m = &mut ctx.accounts.measurement;
        require!(m.status != M_RETIRED, E::MeasurementState);
        m.status = M_RETIRED;
        emit!(MeasurementEvent { digest: m.digest, action: 2, platform: m.platform, active_after_slot: m.active_after_slot });
        Ok(())
    }

    /// A notary key with its grade (B: no measurement; A / A+: a proposed or active measurement), the attestation quote's hash, its
    /// ops payer, and its BatchLog (created by the client just before, owner this program, `batch_log_space()` bytes). Active after
    /// `notary_delay` and, for grade A, `vouch_quorum` witness vouches.
    pub fn propose_notary(ctx: Context<ProposeNotary>, key: Pubkey, grade: u8, measurement: [u8; 32], quote_hash: [u8; 32], ops_payer: Pubkey) -> Result<()> {
        let c = &mut ctx.accounts.config;
        require!(!c.closing, E::Closing);
        require!(grade <= GRADE_A_PLUS, E::BadGrade);
        if grade == GRADE_B {
            require!(measurement == [0u8; 32] && ctx.accounts.measurement.is_none(), E::BadGrade);
        } else {
            let m = ctx.accounts.measurement.as_ref().ok_or(E::BadGrade)?;
            require!(m.digest == measurement && m.status != M_RETIRED, E::BadGrade);
        }
        let info = ctx.accounts.batch_log.to_account_info();
        require!(info.data_len() == batch_log_space(), E::BadBatchLog);
        {
            let mut h = ctx.accounts.batch_log.load_init()?;
            h.notary = key;
            h.ring_len = RING as u32;
            h.cring_len = CRING as u32;
        }
        let slot = now()?;
        let n = &mut ctx.accounts.notary;
        n.key = key;
        n.index = c.notary_seq;
        n.grade = grade;
        n.status = N_PROPOSED;
        n.measurement = measurement;
        n.quote_hash = quote_hash;
        n.ops_payer = ops_payer;
        n.batch_log = info.key();
        n.payer = ctx.accounts.admin.key();
        n.proposed_slot = slot;
        n.activate_after_slot = slot + c.params.notary_delay;
        n.epoch_batches = c.params.epoch_batches;
        n.max_merge_slots = c.params.max_merge_slots;
        n.bump = ctx.bumps.notary;
        c.notary_seq = c.notary_seq.checked_add(1).ok_or(E::Overflow)?;
        c.live.notaries += 1;
        emit!(NotaryEvent { notary: key, index: n.index, action: 0, grade, measurement, witness: Pubkey::default(), slot });
        Ok(())
    }

    /// A witness vouches it checked the notary's attestation quote off chain (CONTRACT §5). AP-15: only a witness serving with at
    /// least `vouch_min_bond` and (unless genesis) `vouch_age` slots of age; its vouch weighs min(bond, vouch_weight_cap).
    pub fn vouch_notary(ctx: Context<VouchNotary>) -> Result<()> {
        let p = ctx.accounts.config.params;
        let slot = now()?;
        let n = &mut ctx.accounts.notary;
        let w = &mut ctx.accounts.witness;
        require!(n.status == N_PROPOSED, E::NotaryState);
        require!(w.leave_at == 0 && w.bond >= p.vouch_min_bond, E::NotEligible);
        require!(w.genesis || slot >= w.registered_slot + p.vouch_age, E::NotEligible);
        // FZ-14: a witness registered after the proposal cannot vouch for it (a key that left and registered again votes once)
        require!(w.registered_slot < n.proposed_slot, E::NotEligible);
        require!(!n.vouchers[..n.vouch_n as usize].contains(&w.index), E::AlreadyVouched);
        require!((n.vouch_n as usize) < VOUCH_SLOTS, E::VouchesFull);
        let at = n.vouch_n as usize;
        n.vouchers[at] = w.index;
        n.vouch_n += 1;
        n.vouch_weight += w.bond.min(p.vouch_weight_cap);
        n.vouch_genesis |= w.genesis;
        w.vouches += 1;
        emit!(NotaryEvent { notary: n.key, index: n.index, action: 1, grade: n.grade, measurement: n.measurement, witness: w.key, slot });
        Ok(())
    }

    /// Permissionless: after the notice; for grade A also an active measurement and the quorum (`vouch_quorum` vouches weighing
    /// `vouch_quorum_bond`, one of them a genesis witness while `genesis_required`).
    pub fn activate_notary(ctx: Context<ActivateNotary>) -> Result<()> {
        let slot = now()?;
        let c = &ctx.accounts.config;
        let (quorum, weight, genesis) = (c.params.vouch_quorum, c.params.vouch_quorum_bond, c.genesis_required);
        let n = &mut ctx.accounts.notary;
        require!(n.status == N_PROPOSED, E::NotaryState);
        require!(slot >= n.activate_after_slot, E::TooEarly);
        if n.grade != GRADE_B {
            let m = ctx.accounts.measurement.as_ref().ok_or(E::BadGrade)?;
            require!(m.digest == n.measurement && m.status == M_ACTIVE, E::BadGrade);
            require!(n.vouch_n >= quorum && n.vouch_weight >= weight && (!genesis || n.vouch_genesis), E::NoQuorum);
        }
        n.status = N_ACTIVE;
        n.activated_slot = slot;
        emit!(NotaryEvent { notary: n.key, index: n.index, action: 2, grade: n.grade, measurement: n.measurement, witness: Pubkey::default(), slot });
        Ok(())
    }

    /// No more batches from this notary; its final settles only within `retire_settle_slots` (A2-07); its unassigned witness accrual
    /// goes to the treasury (no batch of it will ever carry a budget). Its posted batches keep verifying, its promises stay provable.
    pub fn retire_notary(ctx: Context<AdminNotary>) -> Result<()> {
        let n = &mut ctx.accounts.notary;
        require!(n.status == N_PROPOSED || n.status == N_ACTIVE, E::NotaryState);
        n.status = N_RETIRED;
        n.retired_slot = now()?;
        let acc = n.witness_accrued;
        n.witness_accrued = 0;
        ext::shift(&ctx.accounts.witness_pool.to_account_info(), &ctx.accounts.treasury.to_account_info(), acc)?;
        ctx.accounts.witness_pool.outflow += acc;
        ctx.accounts.treasury.inflow += acc;
        emit!(NotaryEvent { notary: n.key, index: n.index, action: 3, grade: n.grade, measurement: n.measurement, witness: Pubkey::default(), slot: now()? });
        Ok(())
    }

    /// The treasury's free lamports to the dev.
    pub fn withdraw_treasury(ctx: Context<WithdrawTreasury>) -> Result<()> {
        let amount = free_of(&ctx.accounts.treasury)?;
        require!(amount > 0, E::NothingToMove);
        ext::shift(&ctx.accounts.treasury.to_account_info(), &ctx.accounts.dev, amount)?;
        ctx.accounts.treasury.outflow += amount;
        emit!(PoolMoved { kind: POOL_TREASURY, action: 1, to: ctx.accounts.dev.key(), lamports: amount });
        Ok(())
    }

    /// The notary's ops payer draws its ops earnings (not the bond), unless the notary is faulted.
    pub fn draw_ops(ctx: Context<NotaryPayer>, amount: u64) -> Result<()> {
        let n = &mut ctx.accounts.notary;
        require!((n.status == N_ACTIVE || n.status == N_RETIRED) && n.activated_slot != 0, E::NotaryState);
        require!(amount > 0 && amount <= n.ops_earned, E::NothingToMove);
        n.ops_earned -= amount;
        ext::shift(&n.to_account_info(), &ctx.accounts.ops_payer.to_account_info(), amount)?;
        emit!(NotaryMoney { notary: n.key, action: 1, bond: n.bond, ops: amount });
        Ok(())
    }

    /// The bond back to the ops payer `unbond_slots` after the notary retired (never once faulted).
    pub fn withdraw_bond(ctx: Context<NotaryPayer>) -> Result<()> {
        let unbond = ctx.accounts.config.params.unbond_slots;
        let n = &mut ctx.accounts.notary;
        require!(n.status == N_RETIRED, E::NotaryState);
        require!(now()? >= n.retired_slot + unbond, E::TooEarly);
        let amount = n.bond;
        require!(amount > 0, E::NothingToMove);
        n.bond = 0;
        ext::shift(&n.to_account_info(), &ctx.accounts.ops_payer.to_account_info(), amount)?;
        emit!(NotaryMoney { notary: n.key, action: 2, bond: amount, ops: 0 });
        Ok(())
    }

    /* ---------------- witnesses ---------------- */

    /// Anyone registers a witness key with a bond of at least `witness_bond` (held in the witness account); `owner` receives its
    /// earnings and, after `request_leave` and `witness_unbond` slots, its bond.
    pub fn register_witness(ctx: Context<RegisterWitness>, owner: Pubkey, bond: u64) -> Result<()> {
        let c = &mut ctx.accounts.config;
        require!(!c.closing, E::Closing);
        require!(c.paused & PAUSE_WITNESSES == 0, E::Paused);
        require!(bond >= c.params.witness_bond, E::BadDeposit);
        system_program::transfer(
            CpiContext::new(ctx.accounts.system_program.key(), system_program::Transfer { from: ctx.accounts.key.to_account_info(), to: ctx.accounts.witness.to_account_info() }),
            bond,
        )?;
        let w = &mut ctx.accounts.witness;
        w.key = ctx.accounts.key.key();
        w.owner = owner;
        w.index = c.witness_seq;
        w.registered_slot = now()?;
        w.bond = bond;
        w.bump = ctx.bumps.witness;
        c.witness_seq = c.witness_seq.checked_add(1).ok_or(E::Overflow)?;
        c.live.witnesses += 1;
        emit!(WitnessEvent { witness: w.key, owner, index: w.index, action: 0, lamports: bond });
        Ok(())
    }

    /// AP-15 bootstrap: the admin names a launch witness (no age needed to vouch; a grade A quorum must hold one while
    /// `genesis_required`).
    pub fn set_genesis_witness(ctx: Context<AdminWitness>) -> Result<()> {
        require!(ctx.accounts.config.genesis_required, E::NotEligible);
        let w = &mut ctx.accounts.witness;
        w.genesis = true;
        emit!(WitnessEvent { witness: w.key, owner: w.owner, index: w.index, action: 4, lamports: w.bond });
        Ok(())
    }

    /// The genesis rule ends for good.
    pub fn end_genesis(ctx: Context<AdminOnly>) -> Result<()> {
        ctx.accounts.config.genesis_required = false;
        Ok(())
    }

    /// The witness stops serving (no more cosigns or vouches); `close_witness` by its key after `witness_unbond` slots.
    pub fn request_leave(ctx: Context<WitnessKey>) -> Result<()> {
        let slot = now()?;
        let unbond = ctx.accounts.config.params.witness_unbond;
        let w = &mut ctx.accounts.witness;
        require!(w.leave_at == 0, E::NotEligible);
        w.leave_at = slot + unbond;
        emit!(WitnessEvent { witness: w.key, owner: w.owner, index: w.index, action: 3, lamports: w.bond });
        Ok(())
    }

    /// A witness cosigns batch `seq` within `cosign_window`, showing the receipt at the sample index derived from the root and its key
    /// (proof it fetched the batch data). The first `cosign_k` cosigners each earn budget / cosign_k of the batch's witness budget
    /// (AP-26: fees this notary actually settled since its previous batch).
    pub fn cosign(ctx: Context<Cosign>, seq: u64, receipt: Vec<u8>, proof: Vec<[u8; 32]>) -> Result<()> {
        let slot = now()?;
        let p = ctx.accounts.config.params;
        let n = &ctx.accounts.notary;
        require!(n.status != N_FAULTED || seq < n.fault_seq, E::FaultedBatch);
        let info = ctx.accounts.batch_log.to_account_info();
        log::check(&info, &n.key)?;
        let mut d = info.try_borrow_mut_data()?;
        let mut e = log::find(&d, seq).ok_or(E::NotInRing)?;
        require!(slot <= e.posted_slot + p.cosign_window, E::CosignClosed);
        require!(slot > e.posted_slot + p.cosign_delay, E::TooEarly);
        let mut c = log::cget(&d, seq);
        require!(c.seq == seq, E::CosignClosed);
        if c.seed == [0u8; 32] {
            c.seed = ext::slot_hash_from(&ctx.accounts.slot_hashes, e.posted_slot + p.cosign_delay)?.ok_or(E::BadSlotHashes)?;
        }
        let w = &mut ctx.accounts.witness;
        require!(w.leave_at == 0, E::NotEligible);
        require!(!c.signers[..c.n as usize].contains(&w.index), E::AlreadyCosigned);
        require!((c.n as usize) < COSIGN_SLOTS, E::CosignsFull);
        let r = parse_receipt(&receipt)?;
        require!(r.notary == n.key && r.batch_seq == seq, E::ReceiptMismatch);
        require!(r.leaf_index == sample_index(&c.seed, &e.root, &w.key, e.size), E::WrongSample);
        let root = root_from_proof(r.leaf_index as u64, e.size as u64, &leaf_hash(&receipt), &proof);
        require!(root == Some(e.root), E::BadProof);
        c.signers[c.n as usize] = w.index;
        c.n += 1;
        e.cosigns = c.n;
        e.signers_hash = signers_next(&e.signers_hash, &w.key);
        e.bond_sum = e.bond_sum.saturating_add(w.bond);
        let mut credit = 0;
        if c.earned < p.cosign_k {
            c.earned += 1;
            let pool = &mut ctx.accounts.witness_pool;
            credit = (c.budget / p.cosign_k as u64).min(free_of(pool)?);
            pool.owed += credit;
            w.earned += credit;
        }
        log::put(&mut d, &e);
        log::cput(&mut d, seq, &c);
        w.cosigns += 1;
        ctx.accounts.config.counters.cosigns += 1;
        emit!(Cosigned { notary: n.key, seq, witness: w.key, cosigns: c.n, credit });
        Ok(())
    }

    /// The witness's earnings to its owner.
    pub fn claim_witness(ctx: Context<ClaimWitness>) -> Result<()> {
        let w = &mut ctx.accounts.witness;
        let amount = w.earned;
        require!(amount > 0, E::NothingToMove);
        let pool = &mut ctx.accounts.witness_pool;
        ext::shift(&pool.to_account_info(), &ctx.accounts.owner, amount)?;
        pool.owed -= amount;
        pool.outflow += amount;
        w.earned = 0;
        w.claimed += amount;
        ctx.accounts.config.counters.witness_paid += amount;
        emit!(WitnessEvent { witness: w.key, owner: w.owner, index: w.index, action: 1, lamports: amount });
        Ok(())
    }

    /* ---------------- the log ---------------- */

    /// Batch `seq` (the notary's next) is posted exactly as the notary's signed head (its Ed25519 instruction right before this
    /// one): the RFC 6962 root of `size` receipt leaves whose after slots span [first_after_slot, last_after_slot]. Any payer submits
    /// it (the enclave key never signs a transaction). The leaves are in the log store before this (witnesses refuse to cosign
    /// otherwise).
    pub fn post_batch(ctx: Context<PostBatch>, seq: u64, root: [u8; 32], size: u32, first_after_slot: u64, last_after_slot: u64) -> Result<()> {
        let slot = now()?;
        let c = &mut ctx.accounts.config;
        require!(!c.closing, E::Closing);
        let n = &mut ctx.accounts.notary;
        require!(n.status == N_ACTIVE, E::NotaryState);
        ext::signed(&ctx.accounts.instructions, 1, &n.key, &head_msg(&crate::ID, &c.domain, &n.key, seq, size, &root, first_after_slot, last_after_slot))?;
        require!(seq == n.next_seq, E::BadSeq);
        require!(size >= 1 && size <= c.params.max_leaves, E::BadSize);
        require!(first_after_slot <= last_after_slot && last_after_slot <= slot, E::BadAfterRange);
        let info = ctx.accounts.batch_log.to_account_info();
        log::check(&info, &n.key)?;
        let mut d = info.try_borrow_mut_data()?;
        let old = log::get(&d, seq);
        if old.posted {
            require!(old.seq / (n.epoch_batches as u64) < n.epochs_folded, E::FoldFirst);
        }
        log::put(&mut d, &log::Entry { seq, root, size, cosigns: 0, posted: true, posted_slot: slot, signers_hash: [0u8; 32], bond_sum: 0 });
        // the cosign entry this batch reuses: what its batch's cosigners left unearned goes back to the notary's accrual
        let prev = log::cget(&d, seq);
        if prev.budget > 0 {
            let k = c.params.cosign_k.max(1) as u64;
            n.witness_accrued += prev.budget - (prev.budget / k) * prev.earned.min(c.params.cosign_k) as u64;
        }
        let budget = n.witness_accrued;
        if budget == 0 {
            // A2-18: a batch nobody is paid to witness: at most one per batch_slots / 2 (half the gateway's window: no lag builds up)
            // (a full batch posts at once, FZ-18: heavy x402 / exempt traffic never waits; A2-11: the wait never passes half of this
            // notary's own merge window)
            let wait = c.params.batch_slots.min(n.max_merge_slots) / 2;
            require!(n.last_free_post_slot == 0 || size == c.params.max_leaves || slot >= n.last_free_post_slot + wait, E::FreeBatchTooSoon);
            n.last_free_post_slot = slot;
        }
        n.witness_accrued = 0;
        log::cput(&mut d, seq, &log::CEntry { seq, budget, ..Default::default() });
        n.next_seq += 1;
        n.last_post_slot = slot;
        n.leaves += size as u64;
        c.counters.batches += 1;
        c.counters.leaves += size as u64;
        emit!(BatchPosted { notary: n.key, seq, root, size, first_after_slot, last_after_slot, slot });
        Ok(())
    }

    /// Permissionless crank: epoch `n` of a notary (batches [n*E, (n+1)*E), all still in the ring, their cosign windows over) folds
    /// into one RFC 6962 root of batch leaves. The caller pays the epoch's rent (back to it at close).
    pub fn fold_epoch(ctx: Context<FoldEpoch>, n: u64) -> Result<()> {
        let slot = now()?;
        let window = ctx.accounts.config.params.cosign_window;
        let nt = &mut ctx.accounts.notary;
        require!(n == nt.epochs_folded, E::EpochOrder);
        let e_len = nt.epoch_batches as u64;
        let first = n * e_len;
        require!(nt.next_seq >= first + e_len, E::EpochNotReady);
        let info = ctx.accounts.batch_log.to_account_info();
        log::check(&info, &nt.key)?;
        let d = info.try_borrow_data()?;
        let mut s = Streamer::new();
        let mut last_posted = 0;
        for seq in first..first + e_len {
            let e = log::find(&d, seq).ok_or(E::EpochNotReady)?;
            s.push(batch_leaf(seq, e.size, &e.root, e.posted_slot, e.cosigns, &e.signers_hash));
            last_posted = e.posted_slot;
        }
        require!(slot > last_posted + window, E::EpochNotReady);
        let root = s.root().ok_or(E::EpochNotReady)?;
        let ep = &mut ctx.accounts.epoch;
        ep.notary = nt.key;
        ep.n = n;
        ep.root = root;
        ep.first_seq = first;
        ep.count = e_len as u32;
        ep.folded_slot = slot;
        ep.payer = ctx.accounts.payer.key();
        ep.bump = ctx.bumps.epoch;
        nt.epochs_folded += 1;
        let c = &mut ctx.accounts.config;
        c.counters.epochs += 1;
        c.live.epochs += 1;
        emit!(EpochFolded { notary: nt.key, n, root, first_seq: first, count: e_len as u32 });
        Ok(())
    }

    /* ---------------- faults ---------------- */

    /// The notary promised `leaf` at (`seq`, `index`) at `issue_slot` (its Ed25519 signature over the promise message is the
    /// instruction right before this one), but batch `seq` on chain has fewer than index + 1 leaves, or holds `other` != `leaf` at
    /// `index` (with its proof).
    /// A batch that left the ring is shown through its epoch (`old` + the epoch account, FZ-10).
    pub fn prove_omission(ctx: Context<ProveFault>, seq: u64, index: u32, leaf: [u8; 32], issue_slot: u64, other: [u8; 32], proof: Vec<[u8; 32]>, old: Option<OldBatch>) -> Result<()> {
        faultable(&ctx.accounts.notary, seq)?;
        let key = ctx.accounts.notary.key;
        ext::signed(&ctx.accounts.instructions, 1, &key, &promise_msg(&crate::ID, &ctx.accounts.config.domain, &key, seq, index, &leaf, issue_slot))?;
        let e = batch_on_chain(&ctx.accounts.notary, &ctx.accounts.batch_log.to_account_info(), ctx.accounts.epoch.as_ref(), seq, old)?.ok_or(E::NotInRing)?;
        if index < e.size {
            require!(root_from_proof(index as u64, e.size as u64, &other, &proof) == Some(e.root), E::BadProof);
            require!(other != leaf, E::NoFault);
        }
        let a = ctx.accounts;
        fault(&mut a.config, &mut a.notary, &mut a.fidelity, &a.prover.key(), &a.recipient, FAULT_OMISSION, seq)
    }

    /// The notary promised (`seq`, `index`, `leaf`) at `issue_slot` (Ed25519 signature over the promise message right before this
    /// instruction), and batch `seq` is not on chain `max_merge_slots` after the issue slot, or was posted later than that, or the
    /// issue slot is in the future.
    pub fn prove_late(ctx: Context<ProveFault>, seq: u64, index: u32, leaf: [u8; 32], issue_slot: u64, old: Option<OldBatch>) -> Result<()> {
        let slot = now()?;
        faultable(&ctx.accounts.notary, seq)?;
        let key = ctx.accounts.notary.key;
        ext::signed(&ctx.accounts.instructions, 1, &key, &promise_msg(&crate::ID, &ctx.accounts.config.domain, &key, seq, index, &leaf, issue_slot))?;
        let deadline = issue_slot.saturating_add(ctx.accounts.notary.max_merge_slots);
        let late = if issue_slot > slot {
            true
        } else if seq >= ctx.accounts.notary.next_seq {
            slot > deadline
        } else {
            let e = batch_on_chain(&ctx.accounts.notary, &ctx.accounts.batch_log.to_account_info(), ctx.accounts.epoch.as_ref(), seq, old)?.ok_or(E::NotInRing)?;
            e.posted_slot > deadline
        };
        require!(late, E::NoFault);
        let a = ctx.accounts;
        fault(&mut a.config, &mut a.notary, &mut a.fidelity, &a.prover.key(), &a.recipient, FAULT_LATE, seq)
    }

    /// Two heads the notary signed for one seq with different (size, root) (two Ed25519 instructions right before this one: head a,
    /// then head b), or one head (`b` none, its Ed25519 instruction right before) whose (size, root) contradicts the batch on chain.
    pub fn prove_equivocation(ctx: Context<ProveFault>, seq: u64, a: Head, b: Option<Head>, old: Option<OldBatch>) -> Result<()> {
        faultable(&ctx.accounts.notary, seq)?;
        let key = ctx.accounts.notary.key;
        let ix = &ctx.accounts.instructions;
        let domain = ctx.accounts.config.domain;
        let msg = |h: &Head| head_msg(&crate::ID, &domain, &key, seq, h.size, &h.root, h.first_after_slot, h.last_after_slot);
        let (size, root) = match b {
            Some(b) => {
                ext::signed(ix, 2, &key, &msg(&a))?;
                ext::signed(ix, 1, &key, &msg(&b))?;
                (b.size, b.root)
            }
            None => {
                ext::signed(ix, 1, &key, &msg(&a))?;
                let e = batch_on_chain(&ctx.accounts.notary, &ctx.accounts.batch_log.to_account_info(), ctx.accounts.epoch.as_ref(), seq, old)?.ok_or(E::NotInRing)?;
                (e.size, e.root)
            }
        };
        require!((size, root) != (a.size, a.root), E::NoFault);
        let acc = ctx.accounts;
        fault(&mut acc.config, &mut acc.notary, &mut acc.fidelity, &acc.prover.key(), &acc.recipient, FAULT_EQUIVOCATION, seq)
    }

    /* ---------------- verify (CPI) ---------------- */

    /// Read-only, free: the receipt's leaf is in batch `seq` of its notary (one hop while the ring holds the batch, else through the
    /// batch's epoch with `epoch_proof`). Returns `VerifyResult` as return data. Fails on a faulted notary's batches from its fault seq
    /// on, unknown batches, a grade above the notary's, an after slot later than the batch, or a bad proof.
    pub fn verify<'info>(ctx: Context<'info, Verify<'info>>, receipt: Vec<u8>, proof: Vec<[u8; 32]>, epoch_proof: Option<EpochProof>) -> Result<VerifyResult> {
        let n = &ctx.accounts.notary;
        let r = parse_receipt(&receipt)?;
        require!(r.notary == n.key, E::ReceiptMismatch);
        require!(n.status != N_PROPOSED, E::NotaryState);
        require!(n.status != N_FAULTED || r.batch_seq < n.fault_seq, E::FaultedBatch);
        require!(r.grade() <= n.grade, E::GradeAboveNotary);
        require!(r.batch_seq < n.next_seq, E::NotInRing);
        let leaf = leaf_hash(&receipt);
        let info = ctx.accounts.batch_log.to_account_info();
        log::check(&info, &n.key)?;
        let (found, cos) = {
            let d = info.try_borrow_data()?;
            (log::find(&d, r.batch_seq), log::cget(&d, r.batch_seq))
        };
        let signers_known = found.is_some() && cos.seq == r.batch_seq;
        let (signers, signers_n) = if signers_known { (cos.signers, cos.n) } else { ([0u32; COSIGN_SLOTS], 0) };
        let signers_bond = found.map_or(0, |e| e.bond_sum);
        let witness_budget = if signers_known { cos.budget } else { 0 };
        let (size, posted_slot, cosigns, signers_hash, via_epoch) = match found {
            Some(e) => {
                require!(root_from_proof(r.leaf_index as u64, e.size as u64, &leaf, &proof) == Some(e.root), E::BadProof);
                (e.size, e.posted_slot, e.cosigns, e.signers_hash, false)
            }
            None => {
                let ep = ctx.accounts.epoch.as_ref().ok_or(E::NeedEpoch)?;
                let p = epoch_proof.as_ref().ok_or(E::NeedEpoch)?;
                require!(ep.notary == n.key && ep.n == r.batch_seq / n.epoch_batches as u64, E::WrongEpoch);
                let root = root_from_proof(r.leaf_index as u64, p.batch_size as u64, &leaf, &proof).ok_or(E::BadProof)?;
                let bl = batch_leaf(r.batch_seq, p.batch_size, &root, p.posted_slot, p.cosigns, &p.signers_hash);
                let at = r.batch_seq - ep.first_seq;
                require!(root_from_proof(at, ep.count as u64, &bl, &p.path) == Some(ep.root), E::BadProof);
                (p.batch_size, p.posted_slot, p.cosigns, p.signers_hash, true)
            }
        };
        require!(r.after_slot <= posted_slot, E::AfterBeyondBatch);
        emit!(Verified { notary: n.key, seq: r.batch_seq, leaf, via_epoch });
        let faulted = n.status == N_FAULTED;
        Ok(VerifyResult {
            version: VERIFY_RESULT_VERSION,
            leaf,
            grade: n.grade,
            notary: n.key,
            notary_index: n.index,
            notary_status: n.status,
            notary_faulted: faulted,
            notary_fault_seq: if faulted { n.fault_seq } else { u64::MAX },
            batch_seq: r.batch_seq,
            leaf_index: r.leaf_index,
            batch_size: size,
            after_slot: r.after_slot,
            before_slot: posted_slot,
            via_epoch,
            witnesses: cosigns,
            witnessed: cosigns >= ctx.accounts.config.params.witness_quorum,
            witness_budget,
            signers_hash,
            signers_bond,
            signers_known,
            signers_n,
            signers,
            provider_id: r.provider_id,
            endpoint_id: r.endpoint_id,
            model_requested_hash: sha256(&[r.model_requested]),
            model_reported_hash: sha256(&[r.model_reported]),
            request_commit: r.request_commit,
            response_commit: r.response_commit,
            usage_in: r.usage_in,
            usage_out: r.usage_out,
            tab: r.tab,
            flags: r.flags,
        })
    }

    /// Read-only, free, for other programs (the stable external interface): a notary's status as return data (`NotaryStatus`), so
    /// nobody reads the Notary account's offsets. Check the return data's program id, as with `verify`.
    pub fn notary_status(ctx: Context<NotaryView>) -> Result<NotaryStatus> {
        let n = &ctx.accounts.notary;
        let faulted = n.status == N_FAULTED;
        Ok(NotaryStatus {
            version: NOTARY_STATUS_VERSION,
            notary: n.key,
            index: n.index,
            grade: n.grade,
            status: n.status,
            faulted,
            fault_seq: if faulted { n.fault_seq } else { u64::MAX },
            fault_slot: n.fault_slot,
            fault_kind: n.fault_kind,
            next_seq: n.next_seq,
            activated_slot: n.activated_slot,
            retired_slot: n.retired_slot,
        })
    }

    /* ---------------- tabs ---------------- */

    /// A prepaid SOL tab. The fee per call is snapshotted; `session_key_hash` = sha256(session public key) for tab tokens;
    /// `min_grade`: only notaries of this grade or above settle it (AP-11).
    pub fn open_tab(ctx: Context<OpenTab>, id: u64, deposit: u64, session_key_hash: [u8; 32], daily_cap: u64, min_grade: u8) -> Result<()> {
        let slot = now()?;
        let c = &mut ctx.accounts.config;
        require!(!c.closing, E::Closing);
        require!(c.paused & PAUSE_TABS == 0, E::Paused);
        require!(deposit >= c.params.min_tab_deposit && deposit <= c.params.max_tab_deposit, E::BadDeposit);
        require!(daily_cap >= c.params.fee_per_call.max(1), E::BadCap);
        require!(min_grade <= GRADE_A_PLUS, E::BadGrade);
        system_program::transfer(
            CpiContext::new(ctx.accounts.system_program.key(), system_program::Transfer { from: ctx.accounts.owner.to_account_info(), to: ctx.accounts.tab.to_account_info() }),
            deposit,
        )?;
        let t = &mut ctx.accounts.tab;
        t.owner = ctx.accounts.owner.key();
        t.id = id;
        t.deposit = deposit;
        t.fee = c.params.fee_per_call;
        t.session_key_hash = session_key_hash;
        t.daily_cap = daily_cap;
        t.day = slot / c.params.day_slots;
        t.min_grade = min_grade;
        t.opened_slot = slot;
        t.bump = ctx.bumps.tab;
        c.counters.tabs_open += 1;
        c.counters.tabs_total += 1;
        emit!(TabEvent { tab: t.key(), owner: t.owner, id, action: 0, lamports: deposit, slot });
        Ok(())
    }

    pub fn top_up(ctx: Context<TopUp>, amount: u64) -> Result<()> {
        let c = &ctx.accounts.config;
        require!(!c.closing, E::Closing);
        require!(c.paused & PAUSE_TABS == 0, E::Paused);
        let t = &ctx.accounts.tab;
        require!(t.close_at == 0, E::TabClosing);
        let held = t.deposit - t.settled;
        require!(amount > 0 && held.checked_add(amount).ok_or(E::Overflow)? <= c.params.max_tab_deposit, E::BadDeposit);
        system_program::transfer(
            CpiContext::new(ctx.accounts.system_program.key(), system_program::Transfer { from: ctx.accounts.owner.to_account_info(), to: ctx.accounts.tab.to_account_info() }),
            amount,
        )?;
        let t = &mut ctx.accounts.tab;
        t.deposit += amount;
        emit!(TabEvent { tab: t.key(), owner: t.owner, id: t.id, action: 1, lamports: amount, slot: now()? });
        Ok(())
    }

    /// A new session key (tokens of the old one stop working at the gateway) and daily cap.
    pub fn set_tab(ctx: Context<OwnerTab>, session_key_hash: [u8; 32], daily_cap: u64) -> Result<()> {
        require!(daily_cap >= ctx.accounts.config.params.fee_per_call.max(1), E::BadCap);
        let t = &mut ctx.accounts.tab;
        require!(t.close_at == 0, E::TabClosing);
        t.session_key_hash = session_key_hash;
        t.daily_cap = daily_cap;
        emit!(TabEvent { tab: t.key(), owner: t.owner, id: t.id, action: 2, lamports: 0, slot: now()? });
        Ok(())
    }

    /// The tab owner (signer, A2-02: nobody else re-points it) shows its token account of the root mint holding at least
    /// `holder_min` whole tokens: the owner's one exemption (`["holder", owner]`, AP-13: one bag, one quota) points at this tab until
    /// now + `exempt_slots`. The token account is passed explicitly (no account scans). The owner pays the record's rent the first time.
    pub fn refresh_exempt(ctx: Context<RefreshExempt>) -> Result<()> {
        let slot = now()?;
        let c = &ctx.accounts.config;
        require!(!c.closing, E::Closing);
        let t = &ctx.accounts.tab;
        let until = holder_until(c, &t.owner, &ctx.accounts.token_account, slot)?;
        let h = &mut ctx.accounts.holder;
        if h.owner == Pubkey::default() {
            h.owner = t.owner;
            h.payer = ctx.accounts.payer.key();
            h.bump = ctx.bumps.holder;
            ctx.accounts.config.live.holders += 1;
        }
        h.tab = t.key();
        h.until_slot = until;
        emit!(TabEvent { tab: t.key(), owner: t.owner, id: t.id, action: 3, lamports: until, slot });
        Ok(())
    }

    /// The notary's signed cumulative meter on a tab (the Ed25519 instruction right before this one, over the settle message bound to
    /// the tab's generation), submitted by any payer: paid calls up to what the deposit, the daily cap and `max_settle` allow (the rest
    /// stays unsettled for a later settle), exempt calls within the owner's daily quota (the owner's `holder` account as remaining
    /// account 0), token counts. Only an active or retired notary of at least the tab's `min_grade`. The amount splits: ops to the
    /// notary (bond first), witnesses, Fidelity Fund, treasury. A replayed message moves nothing.
    pub fn settle<'info>(ctx: Context<'info, Settle<'info>>, paid_calls: u64, exempt_calls: u64, tokens_in: u64, tokens_out: u64, meter_root: [u8; 32]) -> Result<()> {
        let slot = now()?;
        let n = &ctx.accounts.notary;
        let p = ctx.accounts.config.params;
        let retired = n.status == N_RETIRED;
        // FZ-12: only a notary that was activated (a retired-from-proposed one never passed the notice or the quorum)
        require!(n.activated_slot != 0 && (n.status == N_ACTIVE || (retired && slot <= n.retired_slot + p.retire_settle_slots)), E::NotaryState);
        let t = &mut ctx.accounts.tab;
        require!(n.grade >= t.min_grade, E::BadGrade);
        let tab_key = t.key();
        ext::signed(&ctx.accounts.instructions, 1, &n.key, &settle_msg(&crate::ID, &ctx.accounts.config.domain, &tab_key, t.opened_slot, paid_calls, exempt_calls, tokens_in, tokens_out, &meter_root))?;
        let tag = n.index as u32 + 1;
        let i = t.meters.iter().position(|m| m.notary == tag).or_else(|| t.meters.iter().position(|m| m.notary == 0)).ok_or(E::MeterFull)?;
        let mut m = t.meters[i];
        m.notary = tag;
        let d_paid = paid_calls.checked_sub(m.paid).ok_or(E::MeterBackwards)?;
        let d_exempt = exempt_calls.checked_sub(m.exempt).ok_or(E::MeterBackwards)?;
        let d_in = tokens_in.checked_sub(m.tokens_in).ok_or(E::MeterBackwards)?;
        let d_out = tokens_out.checked_sub(m.tokens_out).ok_or(E::MeterBackwards)?;
        let day = slot / p.day_slots;
        // A2-02/03: exempt calls never block the paid part; those not admitted (no fresh holder record on this tab, or over today's
        // quota, which is clamped) are dropped
        let mut exempt_ok = 0u64;
        if d_exempt > 0 {
            if let Some(hi) = ctx.remaining_accounts.first() {
                if hi.is_writable && hi.owner == &crate::ID {
                    if let Ok(mut h) = Account::<Holder>::try_from(hi) {
                        if h.owner == t.owner && h.tab == tab_key && h.until_slot.saturating_add(p.day_slots) >= slot {
                            if h.day != day {
                                h.day = day;
                                h.used_today = 0;
                            }
                            exempt_ok = d_exempt.min((p.exempt_quota as u64).saturating_sub(h.used_today as u64));
                            h.used_today += exempt_ok as u32;
                            h.exit(&crate::ID)?;
                        }
                    }
                }
            }
        }
        let fee = t.fee.min(p.fee_per_call);
        let calls = if fee == 0 {
            d_paid
        } else {
            // A2-19: the daily cap was taken when this was reserved
            let room = (t.deposit - t.settled).min(p.max_settle).min(m.unspent());
            d_paid.min(room / fee)
        };
        let amount = calls * fee;
        require!(calls > 0 || d_exempt > 0 || d_in > 0 || d_out > 0, E::NothingToSettle);
        m.paid += calls;
        m.charged += amount;
        m.exempt = exempt_calls;
        m.tokens_in = tokens_in;
        m.tokens_out = tokens_out;
        t.meters[i] = m;
        t.settled += amount;
        let mut parts = split(amount, &p);
        if retired {
            // A2-07: no batch of a retired notary will carry a witness budget: its witness share goes to the treasury
            parts[3] += parts[1];
            parts[1] = 0;
        }
        let tab_info = t.to_account_info();
        let a = ctx.accounts;
        for (pool, part) in [(&mut a.witness_pool, parts[1]), (&mut a.fidelity, parts[2]), (&mut a.treasury, parts[3])] {
            ext::shift(&tab_info, &pool.to_account_info(), part)?;
            pool.inflow += part;
        }
        let nt = &mut a.notary;
        nt.witness_accrued += parts[1];
        ext::shift(&tab_info, &nt.to_account_info(), parts[0])?;
        let to_bond = parts[0].min(p.bond_target.saturating_sub(nt.bond));
        nt.bond += to_bond;
        nt.ops_earned += parts[0] - to_bond;
        if parts[0] > 0 {
            emit!(NotaryMoney { notary: nt.key, action: 0, bond: to_bond, ops: parts[0] - to_bond });
        }
        let k = &mut a.config.counters;
        k.calls_paid += calls;
        k.calls_exempt += exempt_ok;
        k.tokens_in += d_in;
        k.tokens_out += d_out;
        k.fees_settled += amount;
        emit!(Settled { tab: a.tab.key(), notary: a.notary.key, calls, amount, exempt: exempt_ok, exempt_dropped: d_exempt - exempt_ok, tokens_in: d_in, tokens_out: d_out, unsettled_calls: d_paid - calls, meter_root });
        Ok(())
    }

    /// A2-04/A2-16: a notary reserves part of a tab's deposit for the calls it admits (its signed cumulative reservation, the Ed25519
    /// instruction right before this one, submitted by any payer): only from the deposit no other notary holds. A settle never moves
    /// more than the notary's unspent reservation, so each notary admits calls only up to what is reserved for it. A notary's unspent
    /// reservation is at most RESERVE_MAX_CALLS calls' worth (FZ-17); reservations of a day stay within the tab's daily cap (A2-19).
    pub fn reserve(ctx: Context<Reserve>, reserved: u64) -> Result<()> {
        let n = &ctx.accounts.notary;
        require!(n.status == N_ACTIVE && n.activated_slot != 0, E::NotaryState);
        let t = &mut ctx.accounts.tab;
        require!(n.grade >= t.min_grade, E::BadGrade);
        require!(t.close_at == 0, E::TabClosing);
        let tab_key = t.key();
        ext::signed(&ctx.accounts.instructions, 1, &n.key, &reserve_msg(&crate::ID, &ctx.accounts.config.domain, &tab_key, t.opened_slot, reserved))?;
        let tag = n.index as u32 + 1;
        let i = t.meters.iter().position(|m| m.notary == tag).or_else(|| t.meters.iter().position(|m| m.notary == 0)).ok_or(E::MeterFull)?;
        let mut m = t.meters[i];
        m.notary = tag;
        let added = reserved.checked_sub(m.reserved).ok_or(E::MeterBackwards)?;
        require!(added > 0, E::NothingToSettle);
        let held: u64 = t.meters.iter().map(|x| x.unspent()).sum();
        require!(added <= (t.deposit - t.settled).saturating_sub(held), E::NoAllowance);
        m.reserved = reserved;
        // FZ-17: no notary holds more than RESERVE_MAX_CALLS calls' worth unspent: one notary cannot lock a tab away from the others
        let p = ctx.accounts.config.params;
        require!(m.unspent() <= RESERVE_MAX_CALLS * t.fee.min(p.fee_per_call), E::NoAllowance);
        // A2-19: the daily cap is taken here; a settle inside this reservation does not depend on a cap lowered later
        let day = now()? / p.day_slots;
        if t.day != day {
            t.day = day;
            t.spent_today = 0;
        }
        require!(t.spent_today.checked_add(added).ok_or(E::Overflow)? <= t.daily_cap, E::OverDailyCap);
        t.spent_today += added;
        t.meters[i] = m;
        emit!(Reserved { tab: tab_key, notary: n.key, reserved, added });
        Ok(())
    }

    /// Permissionless (A2-05): frees a tab's meter slot held by a faulted notary, or by a retired one after `retire_settle_slots`.
    pub fn free_meter(ctx: Context<FreeMeter>) -> Result<()> {
        let slot = now()?;
        let n = &ctx.accounts.notary;
        let p = ctx.accounts.config.params;
        require!(n.status == N_FAULTED || (n.status == N_RETIRED && slot > n.retired_slot + p.retire_settle_slots), E::NotaryState);
        let t = &mut ctx.accounts.tab;
        let tag = n.index as u32 + 1;
        let i = t.meters.iter().position(|m| m.notary == tag).ok_or(E::NothingToMove)?;
        t.meters[i] = Meter::default();
        Ok(())
    }

    /// The owner starts the close timer: `close_tab` after `close_delay` (a final settle may land in the window).
    pub fn request_close(ctx: Context<OwnerTab>) -> Result<()> {
        let slot = now()?;
        let delay = ctx.accounts.config.params.close_delay;
        let t = &mut ctx.accounts.tab;
        require!(t.close_at == 0, E::TabClosing);
        t.close_at = slot + delay;
        emit!(TabEvent { tab: t.key(), owner: t.owner, id: t.id, action: 4, lamports: 0, slot });
        Ok(())
    }

    /// Permissionless once the close timer ran out, or at once while the program is closing: what the tab holds and its rent go
    /// to the owner.
    pub fn close_tab(ctx: Context<CloseTab>) -> Result<()> {
        let slot = now()?;
        let t = &ctx.accounts.tab;
        require!(ctx.accounts.config.closing || (t.close_at != 0 && slot >= t.close_at), E::TabNotClosable);
        let back = t.deposit - t.settled;
        emit!(TabEvent { tab: t.key(), owner: t.owner, id: t.id, action: 5, lamports: back, slot });
        ext::close(&ctx.accounts.tab.to_account_info(), &ctx.accounts.owner)?;
        ctx.accounts.config.counters.tabs_open -= 1;
        Ok(())
    }

    /* ---------------- closing (admin, one run, no waiting) ---------------- */

    /// No new tab, top-up, witness, notary, measurement or batch from now on; tabs close at once to their owners.
    pub fn close_begin(ctx: Context<AdminOnly>) -> Result<()> {
        let c = &mut ctx.accounts.config;
        c.closing = true;
        c.paused = PAUSE_TABS | PAUSE_WITNESSES;
        Ok(())
    }

    /// A witness leaves (its key signs, `witness_unbond` slots after `request_leave`), or the admin closes it while closing: its
    /// earnings, bond and rent to its owner.
    pub fn close_witness(ctx: Context<CloseWitness>) -> Result<()> {
        let c = &mut ctx.accounts.config;
        let w = &ctx.accounts.witness;
        let who = ctx.accounts.authority.key();
        let leaving = w.leave_at != 0 && now()? >= w.leave_at;
        require!((who == w.key && leaving) || (who == c.admin && c.closing), E::NotWitness);
        let amount = w.earned;
        let pool = &mut ctx.accounts.witness_pool;
        ext::shift(&pool.to_account_info(), &ctx.accounts.owner, amount)?;
        pool.owed -= amount;
        pool.outflow += amount;
        c.counters.witness_paid += amount;
        c.live.witnesses -= 1;
        emit!(WitnessEvent { witness: w.key, owner: w.owner, index: w.index, action: 2, lamports: amount });
        ext::close(&ctx.accounts.witness.to_account_info(), &ctx.accounts.owner)
    }

    /// While closing: a notary and its BatchLog; its bond and ops earnings to its ops payer, the rents to whoever paid them.
    pub fn close_notary(ctx: Context<CloseNotary>) -> Result<()> {
        let c = &mut ctx.accounts.config;
        require!(c.closing, E::NotClosing);
        let n = &ctx.accounts.notary;
        require_keys_eq!(ctx.accounts.batch_log.key(), n.batch_log, E::BadBatchLog);
        emit!(NotaryEvent { notary: n.key, index: n.index, action: 4, grade: n.grade, measurement: n.measurement, witness: Pubkey::default(), slot: now()? });
        c.live.notaries -= 1;
        let held = n.bond + n.ops_earned;
        ext::shift(&ctx.accounts.notary.to_account_info(), &ctx.accounts.ops_payer, held)?;
        ext::close(&ctx.accounts.batch_log, &ctx.accounts.payer)?;
        ext::close(&ctx.accounts.notary.to_account_info(), &ctx.accounts.payer)
    }

    /// The owner drops its exemption record, or the admin while closing: rent to whoever paid it.
    pub fn close_holder(ctx: Context<CloseHolder>) -> Result<()> {
        let c = &mut ctx.accounts.config;
        let who = ctx.accounts.authority.key();
        require!(who == ctx.accounts.holder.owner || (who == c.admin && c.closing), E::NotTabOwner);
        c.live.holders -= 1;
        ext::close(&ctx.accounts.holder.to_account_info(), &ctx.accounts.payer)
    }

    /// While closing: an epoch, rent to whoever folded it.
    pub fn close_epoch(ctx: Context<CloseEpoch>) -> Result<()> {
        let c = &mut ctx.accounts.config;
        require!(c.closing, E::NotClosing);
        c.live.epochs -= 1;
        ext::close(&ctx.accounts.epoch.to_account_info(), &ctx.accounts.payer)
    }

    /// While closing: a measurement, rent to whoever proposed it.
    pub fn close_measurement(ctx: Context<CloseMeasurement>) -> Result<()> {
        let c = &mut ctx.accounts.config;
        require!(c.closing, E::NotClosing);
        let m = &ctx.accounts.measurement;
        emit!(MeasurementEvent { digest: m.digest, action: 3, platform: m.platform, active_after_slot: m.active_after_slot });
        c.live.measurements -= 1;
        ext::close(&ctx.accounts.measurement.to_account_info(), &ctx.accounts.payer)
    }

    /// While closing, once no tab, witness, notary, epoch or measurement is left: every pool and the config to the dev. The program
    /// then owns nothing.
    pub fn close_config(ctx: Context<CloseConfig>) -> Result<()> {
        let c = &ctx.accounts.config;
        require!(c.closing, E::NotClosing);
        require!(c.counters.tabs_open == 0 && c.live == Live::default() && ctx.accounts.witness_pool.owed == 0, E::StillLive);
        let dev = &ctx.accounts.dev;
        for (k, p) in [
            (POOL_WITNESS, ctx.accounts.witness_pool.to_account_info()),
            (POOL_FIDELITY, ctx.accounts.fidelity.to_account_info()),
            (POOL_TREASURY, ctx.accounts.treasury.to_account_info()),
        ] {
            emit!(PoolMoved { kind: k, action: 2, to: dev.key(), lamports: p.lamports() });
            ext::close(&p, dev)?;
        }
        ext::close(&ctx.accounts.config.to_account_info(), dev)
    }
}

/// A signed head's contents (the rest of the message is fixed by the program, the notary and the seq).
#[derive(AnchorSerialize, AnchorDeserialize, Clone, Copy, PartialEq, Eq, Debug)]
pub struct Head {
    pub size: u32,
    pub root: [u8; 32],
    pub first_after_slot: u64,
    pub last_after_slot: u64,
}

fn holder_until(c: &Config, owner: &Pubkey, holder: &AccountInfo, slot: u64) -> Result<u64> {
    require!(c.root_mint != Pubkey::default(), E::NoRootMint);
    let (mint, who, amount) = ext::token_view(holder).ok_or(E::NotHolder)?;
    let min = (c.params.holder_min as u128) * 10u128.pow(c.root_decimals as u32);
    require!(mint == c.root_mint && who == *owner && amount as u128 >= min, E::NotHolder);
    Ok(slot + c.params.exempt_slots)
}

/* ---------------- accounts ---------------- */

#[derive(Accounts)]
pub struct InitConfig<'info> {
    #[account(mut)]
    pub admin: Signer<'info>,
    #[account(init, payer = admin, space = 8 + Config::INIT_SPACE, seeds = [CONFIG_SEED], bump)]
    pub config: Box<Account<'info, Config>>,
    #[account(init, payer = admin, space = 8 + Pool::INIT_SPACE, seeds = [POOL_SEED, &[POOL_WITNESS]], bump)]
    pub witness_pool: Account<'info, Pool>,
    #[account(init, payer = admin, space = 8 + Pool::INIT_SPACE, seeds = [POOL_SEED, &[POOL_FIDELITY]], bump)]
    pub fidelity: Account<'info, Pool>,
    #[account(init, payer = admin, space = 8 + Pool::INIT_SPACE, seeds = [POOL_SEED, &[POOL_TREASURY]], bump)]
    pub treasury: Account<'info, Pool>,
    /// CHECK: this program's ProgramData (address derived and upgrade authority read in `init_config`)
    pub program_data: UncheckedAccount<'info>,
    pub system_program: Program<'info, System>,
}

#[derive(Accounts)]
pub struct AdminOnly<'info> {
    pub admin: Signer<'info>,
    #[account(mut, seeds = [CONFIG_SEED], bump = config.bump, has_one = admin @ E::NotAdmin)]
    pub config: Box<Account<'info, Config>>,
}

#[derive(Accounts)]
pub struct SetRootMint<'info> {
    pub admin: Signer<'info>,
    #[account(mut, seeds = [CONFIG_SEED], bump = config.bump, has_one = admin @ E::NotAdmin)]
    pub config: Box<Account<'info, Config>>,
    /// CHECK: an SPL Token or Token-2022 mint, read by hand
    pub mint: UncheckedAccount<'info>,
}

#[derive(Accounts)]
#[instruction(digest: [u8; 32])]
pub struct ProposeMeasurement<'info> {
    #[account(mut)]
    pub admin: Signer<'info>,
    #[account(mut, seeds = [CONFIG_SEED], bump = config.bump, has_one = admin @ E::NotAdmin)]
    pub config: Box<Account<'info, Config>>,
    #[account(init, payer = admin, space = 8 + Measurement::INIT_SPACE, seeds = [MEASUREMENT_SEED, digest.as_ref()], bump)]
    pub measurement: Account<'info, Measurement>,
    pub system_program: Program<'info, System>,
}

#[derive(Accounts)]
pub struct MeasurementCrank<'info> {
    #[account(mut, seeds = [MEASUREMENT_SEED, measurement.digest.as_ref()], bump = measurement.bump)]
    pub measurement: Account<'info, Measurement>,
}

#[derive(Accounts)]
pub struct AdminMeasurement<'info> {
    pub admin: Signer<'info>,
    #[account(seeds = [CONFIG_SEED], bump = config.bump, has_one = admin @ E::NotAdmin)]
    pub config: Box<Account<'info, Config>>,
    #[account(mut, seeds = [MEASUREMENT_SEED, measurement.digest.as_ref()], bump = measurement.bump)]
    pub measurement: Account<'info, Measurement>,
}

#[derive(Accounts)]
#[instruction(key: Pubkey)]
pub struct ProposeNotary<'info> {
    #[account(mut)]
    pub admin: Signer<'info>,
    #[account(mut, seeds = [CONFIG_SEED], bump = config.bump, has_one = admin @ E::NotAdmin)]
    pub config: Box<Account<'info, Config>>,
    #[account(init, payer = admin, space = 8 + Notary::INIT_SPACE, seeds = [NOTARY_SEED, key.as_ref()], bump)]
    pub notary: Box<Account<'info, Notary>>,
    #[account(zero)]
    pub batch_log: AccountLoader<'info, BatchLog>,
    pub measurement: Option<Account<'info, Measurement>>,
    pub system_program: Program<'info, System>,
}

#[derive(Accounts)]
pub struct VouchNotary<'info> {
    pub key: Signer<'info>,
    #[account(seeds = [CONFIG_SEED], bump = config.bump)]
    pub config: Box<Account<'info, Config>>,
    #[account(mut, seeds = [WITNESS_SEED, key.key().as_ref()], bump = witness.bump)]
    pub witness: Account<'info, Witness>,
    #[account(mut, seeds = [NOTARY_SEED, notary.key.as_ref()], bump = notary.bump)]
    pub notary: Box<Account<'info, Notary>>,
}

#[derive(Accounts)]
pub struct ActivateNotary<'info> {
    #[account(seeds = [CONFIG_SEED], bump = config.bump)]
    pub config: Box<Account<'info, Config>>,
    #[account(mut, seeds = [NOTARY_SEED, notary.key.as_ref()], bump = notary.bump)]
    pub notary: Box<Account<'info, Notary>>,
    pub measurement: Option<Account<'info, Measurement>>,
}

#[derive(Accounts)]
pub struct AdminNotary<'info> {
    pub admin: Signer<'info>,
    #[account(seeds = [CONFIG_SEED], bump = config.bump, has_one = admin @ E::NotAdmin)]
    pub config: Box<Account<'info, Config>>,
    #[account(mut, seeds = [NOTARY_SEED, notary.key.as_ref()], bump = notary.bump)]
    pub notary: Box<Account<'info, Notary>>,
    #[account(mut, seeds = [POOL_SEED, &[POOL_WITNESS]], bump = witness_pool.bump)]
    pub witness_pool: Account<'info, Pool>,
    #[account(mut, seeds = [POOL_SEED, &[POOL_TREASURY]], bump = treasury.bump)]
    pub treasury: Account<'info, Pool>,
}

#[derive(Accounts)]
pub struct WithdrawTreasury<'info> {
    pub admin: Signer<'info>,
    #[account(seeds = [CONFIG_SEED], bump = config.bump, has_one = admin @ E::NotAdmin, has_one = dev @ E::WrongRecipient)]
    pub config: Box<Account<'info, Config>>,
    #[account(mut, seeds = [POOL_SEED, &[POOL_TREASURY]], bump = treasury.bump)]
    pub treasury: Account<'info, Pool>,
    /// CHECK: the config's dev
    #[account(mut)]
    pub dev: UncheckedAccount<'info>,
}

#[derive(Accounts)]
pub struct NotaryPayer<'info> {
    #[account(mut)]
    pub ops_payer: Signer<'info>,
    #[account(seeds = [CONFIG_SEED], bump = config.bump)]
    pub config: Box<Account<'info, Config>>,
    #[account(mut, seeds = [NOTARY_SEED, notary.key.as_ref()], bump = notary.bump, has_one = ops_payer @ E::NotOpsPayer)]
    pub notary: Box<Account<'info, Notary>>,
}

#[derive(Accounts)]
pub struct AdminWitness<'info> {
    pub admin: Signer<'info>,
    #[account(seeds = [CONFIG_SEED], bump = config.bump, has_one = admin @ E::NotAdmin)]
    pub config: Box<Account<'info, Config>>,
    #[account(mut, seeds = [WITNESS_SEED, witness.key.as_ref()], bump = witness.bump)]
    pub witness: Account<'info, Witness>,
}

#[derive(Accounts)]
pub struct WitnessKey<'info> {
    pub key: Signer<'info>,
    #[account(seeds = [CONFIG_SEED], bump = config.bump)]
    pub config: Box<Account<'info, Config>>,
    #[account(mut, seeds = [WITNESS_SEED, key.key().as_ref()], bump = witness.bump)]
    pub witness: Account<'info, Witness>,
}

#[derive(Accounts)]
#[instruction(owner: Pubkey)]
pub struct RegisterWitness<'info> {
    #[account(mut)]
    pub key: Signer<'info>,
    /// CHECK: FZ-11: the owner must be a system account (a wallet), so its earnings, bond and rent can always be paid out
    #[account(address = owner @ E::WrongRecipient, owner = system_program::ID @ E::WrongRecipient)]
    pub owner_account: UncheckedAccount<'info>,
    #[account(mut, seeds = [CONFIG_SEED], bump = config.bump)]
    pub config: Box<Account<'info, Config>>,
    #[account(init, payer = key, space = 8 + Witness::INIT_SPACE, seeds = [WITNESS_SEED, key.key().as_ref()], bump)]
    pub witness: Account<'info, Witness>,
    pub system_program: Program<'info, System>,
}

#[derive(Accounts)]
pub struct Cosign<'info> {
    pub key: Signer<'info>,
    #[account(mut, seeds = [CONFIG_SEED], bump = config.bump)]
    pub config: Box<Account<'info, Config>>,
    #[account(mut, seeds = [WITNESS_SEED, key.key().as_ref()], bump = witness.bump)]
    pub witness: Account<'info, Witness>,
    #[account(seeds = [NOTARY_SEED, notary.key.as_ref()], bump = notary.bump)]
    pub notary: Box<Account<'info, Notary>>,
    /// CHECK: the notary's BatchLog (bound and checked in `log::check`)
    #[account(mut, address = notary.batch_log @ E::BadBatchLog)]
    pub batch_log: UncheckedAccount<'info>,
    #[account(mut, seeds = [POOL_SEED, &[POOL_WITNESS]], bump = witness_pool.bump)]
    pub witness_pool: Account<'info, Pool>,
    /// CHECK: the SlotHashes sysvar (address checked in `ext::slot_hash_from`)
    pub slot_hashes: UncheckedAccount<'info>,
}

#[derive(Accounts)]
pub struct ClaimWitness<'info> {
    pub key: Signer<'info>,
    #[account(mut, seeds = [CONFIG_SEED], bump = config.bump)]
    pub config: Box<Account<'info, Config>>,
    #[account(mut, seeds = [WITNESS_SEED, key.key().as_ref()], bump = witness.bump, has_one = owner @ E::WrongRecipient)]
    pub witness: Account<'info, Witness>,
    /// CHECK: the witness's owner
    #[account(mut)]
    pub owner: UncheckedAccount<'info>,
    #[account(mut, seeds = [POOL_SEED, &[POOL_WITNESS]], bump = witness_pool.bump)]
    pub witness_pool: Account<'info, Pool>,
}

#[derive(Accounts)]
pub struct PostBatch<'info> {
    pub payer: Signer<'info>,
    #[account(mut, seeds = [CONFIG_SEED], bump = config.bump)]
    pub config: Box<Account<'info, Config>>,
    #[account(mut, seeds = [NOTARY_SEED, notary.key.as_ref()], bump = notary.bump)]
    pub notary: Box<Account<'info, Notary>>,
    /// CHECK: the notary's BatchLog (bound and checked in `log::check`)
    #[account(mut, address = notary.batch_log @ E::BadBatchLog)]
    pub batch_log: UncheckedAccount<'info>,
    /// CHECK: the instructions sysvar (address checked in `ext::signed`)
    pub instructions: UncheckedAccount<'info>,
}

#[derive(Accounts)]
#[instruction(n: u64)]
pub struct FoldEpoch<'info> {
    #[account(mut)]
    pub payer: Signer<'info>,
    #[account(mut, seeds = [CONFIG_SEED], bump = config.bump)]
    pub config: Box<Account<'info, Config>>,
    #[account(mut, seeds = [NOTARY_SEED, notary.key.as_ref()], bump = notary.bump)]
    pub notary: Box<Account<'info, Notary>>,
    /// CHECK: the notary's BatchLog (bound and checked in `log::check`)
    #[account(address = notary.batch_log @ E::BadBatchLog)]
    pub batch_log: UncheckedAccount<'info>,
    #[account(init, payer = payer, space = 8 + Epoch::INIT_SPACE, seeds = [EPOCH_SEED, notary.key.as_ref(), &n.to_le_bytes()], bump)]
    pub epoch: Account<'info, Epoch>,
    pub system_program: Program<'info, System>,
}

#[derive(Accounts)]
pub struct ProveFault<'info> {
    pub prover: Signer<'info>,
    /// CHECK: receives the bounty (any account)
    #[account(mut)]
    pub recipient: UncheckedAccount<'info>,
    #[account(mut, seeds = [CONFIG_SEED], bump = config.bump)]
    pub config: Box<Account<'info, Config>>,
    #[account(mut, seeds = [NOTARY_SEED, notary.key.as_ref()], bump = notary.bump)]
    pub notary: Box<Account<'info, Notary>>,
    /// CHECK: the notary's BatchLog (bound and checked in `log::check`)
    #[account(address = notary.batch_log @ E::BadBatchLog)]
    pub batch_log: UncheckedAccount<'info>,
    #[account(mut, seeds = [POOL_SEED, &[POOL_FIDELITY]], bump = fidelity.bump)]
    pub fidelity: Account<'info, Pool>,
    /// CHECK: the instructions sysvar (address checked in `ext::signed`)
    pub instructions: UncheckedAccount<'info>,
    /// The batch's epoch when the batch left the ring (FZ-10).
    pub epoch: Option<Account<'info, Epoch>>,
}

#[derive(Accounts)]
pub struct NotaryView<'info> {
    #[account(seeds = [NOTARY_SEED, notary.key.as_ref()], bump = notary.bump)]
    pub notary: Box<Account<'info, Notary>>,
}

#[derive(Accounts)]
pub struct Verify<'info> {
    #[account(seeds = [CONFIG_SEED], bump = config.bump)]
    pub config: Box<Account<'info, Config>>,
    pub notary: Box<Account<'info, Notary>>,
    /// CHECK: the notary's BatchLog (bound and checked in `log::check`)
    #[account(address = notary.batch_log @ E::BadBatchLog)]
    pub batch_log: UncheckedAccount<'info>,
    pub epoch: Option<Account<'info, Epoch>>,
}

#[derive(Accounts)]
#[instruction(id: u64)]
pub struct OpenTab<'info> {
    #[account(mut)]
    pub owner: Signer<'info>,
    #[account(mut, seeds = [CONFIG_SEED], bump = config.bump)]
    pub config: Box<Account<'info, Config>>,
    #[account(init, payer = owner, space = 8 + Tab::INIT_SPACE, seeds = [TAB_SEED, owner.key().as_ref(), &id.to_le_bytes()], bump)]
    pub tab: Box<Account<'info, Tab>>,
    pub system_program: Program<'info, System>,
}

#[derive(Accounts)]
pub struct TopUp<'info> {
    #[account(mut)]
    pub owner: Signer<'info>,
    #[account(seeds = [CONFIG_SEED], bump = config.bump)]
    pub config: Box<Account<'info, Config>>,
    #[account(mut, seeds = [TAB_SEED, owner.key().as_ref(), &tab.id.to_le_bytes()], bump = tab.bump, has_one = owner @ E::NotTabOwner)]
    pub tab: Box<Account<'info, Tab>>,
    pub system_program: Program<'info, System>,
}

#[derive(Accounts)]
pub struct OwnerTab<'info> {
    pub owner: Signer<'info>,
    #[account(seeds = [CONFIG_SEED], bump = config.bump)]
    pub config: Box<Account<'info, Config>>,
    #[account(mut, seeds = [TAB_SEED, owner.key().as_ref(), &tab.id.to_le_bytes()], bump = tab.bump, has_one = owner @ E::NotTabOwner)]
    pub tab: Box<Account<'info, Tab>>,
}

#[derive(Accounts)]
pub struct RefreshExempt<'info> {
    #[account(mut, address = tab.owner @ E::NotTabOwner)]
    pub payer: Signer<'info>,
    #[account(mut, seeds = [CONFIG_SEED], bump = config.bump)]
    pub config: Box<Account<'info, Config>>,
    #[account(seeds = [TAB_SEED, tab.owner.as_ref(), &tab.id.to_le_bytes()], bump = tab.bump)]
    pub tab: Box<Account<'info, Tab>>,
    #[account(init_if_needed, payer = payer, space = 8 + Holder::INIT_SPACE, seeds = [HOLDER_SEED, tab.owner.as_ref()], bump)]
    pub holder: Box<Account<'info, Holder>>,
    /// CHECK: the owner's token account of the root mint, read by hand
    pub token_account: UncheckedAccount<'info>,
    pub system_program: Program<'info, System>,
}

#[derive(Accounts)]
pub struct Settle<'info> {
    #[account(mut, seeds = [CONFIG_SEED], bump = config.bump)]
    pub config: Box<Account<'info, Config>>,
    #[account(mut, seeds = [NOTARY_SEED, notary.key.as_ref()], bump = notary.bump)]
    pub notary: Box<Account<'info, Notary>>,
    #[account(mut, seeds = [TAB_SEED, tab.owner.as_ref(), &tab.id.to_le_bytes()], bump = tab.bump)]
    pub tab: Box<Account<'info, Tab>>,
    #[account(mut, seeds = [POOL_SEED, &[POOL_WITNESS]], bump = witness_pool.bump)]
    pub witness_pool: Box<Account<'info, Pool>>,
    #[account(mut, seeds = [POOL_SEED, &[POOL_FIDELITY]], bump = fidelity.bump)]
    pub fidelity: Box<Account<'info, Pool>>,
    #[account(mut, seeds = [POOL_SEED, &[POOL_TREASURY]], bump = treasury.bump)]
    pub treasury: Box<Account<'info, Pool>>,
    /// CHECK: the instructions sysvar (address checked in `ext::signed`)
    pub instructions: UncheckedAccount<'info>,
}

#[derive(Accounts)]
pub struct Reserve<'info> {
    #[account(seeds = [CONFIG_SEED], bump = config.bump)]
    pub config: Box<Account<'info, Config>>,
    #[account(seeds = [NOTARY_SEED, notary.key.as_ref()], bump = notary.bump)]
    pub notary: Box<Account<'info, Notary>>,
    #[account(mut, seeds = [TAB_SEED, tab.owner.as_ref(), &tab.id.to_le_bytes()], bump = tab.bump)]
    pub tab: Box<Account<'info, Tab>>,
    /// CHECK: the instructions sysvar (address checked in `ext::signed`)
    pub instructions: UncheckedAccount<'info>,
}

#[derive(Accounts)]
pub struct FreeMeter<'info> {
    #[account(seeds = [CONFIG_SEED], bump = config.bump)]
    pub config: Box<Account<'info, Config>>,
    #[account(seeds = [NOTARY_SEED, notary.key.as_ref()], bump = notary.bump)]
    pub notary: Box<Account<'info, Notary>>,
    #[account(mut, seeds = [TAB_SEED, tab.owner.as_ref(), &tab.id.to_le_bytes()], bump = tab.bump)]
    pub tab: Box<Account<'info, Tab>>,
}

#[derive(Accounts)]
pub struct CloseTab<'info> {
    #[account(mut, seeds = [CONFIG_SEED], bump = config.bump)]
    pub config: Box<Account<'info, Config>>,
    #[account(mut, seeds = [TAB_SEED, tab.owner.as_ref(), &tab.id.to_le_bytes()], bump = tab.bump, has_one = owner @ E::WrongRecipient)]
    pub tab: Box<Account<'info, Tab>>,
    /// CHECK: the tab's owner
    #[account(mut)]
    pub owner: UncheckedAccount<'info>,
}

#[derive(Accounts)]
pub struct CloseWitness<'info> {
    pub authority: Signer<'info>,
    #[account(mut, seeds = [CONFIG_SEED], bump = config.bump)]
    pub config: Box<Account<'info, Config>>,
    #[account(mut, seeds = [WITNESS_SEED, witness.key.as_ref()], bump = witness.bump, has_one = owner @ E::WrongRecipient)]
    pub witness: Account<'info, Witness>,
    /// CHECK: the witness's owner
    #[account(mut)]
    pub owner: UncheckedAccount<'info>,
    #[account(mut, seeds = [POOL_SEED, &[POOL_WITNESS]], bump = witness_pool.bump)]
    pub witness_pool: Account<'info, Pool>,
}

#[derive(Accounts)]
pub struct CloseNotary<'info> {
    pub admin: Signer<'info>,
    #[account(mut, seeds = [CONFIG_SEED], bump = config.bump, has_one = admin @ E::NotAdmin)]
    pub config: Box<Account<'info, Config>>,
    #[account(mut, seeds = [NOTARY_SEED, notary.key.as_ref()], bump = notary.bump, has_one = payer @ E::WrongRecipient, has_one = ops_payer @ E::WrongRecipient)]
    pub notary: Box<Account<'info, Notary>>,
    /// CHECK: the notary's ops payer (receives its bond and ops earnings)
    #[account(mut)]
    pub ops_payer: UncheckedAccount<'info>,
    /// CHECK: the notary's BatchLog (address checked against the notary)
    #[account(mut, owner = crate::ID @ E::BadBatchLog)]
    pub batch_log: UncheckedAccount<'info>,
    /// CHECK: who paid the notary's rent
    #[account(mut)]
    pub payer: UncheckedAccount<'info>,
}

#[derive(Accounts)]
pub struct CloseHolder<'info> {
    pub authority: Signer<'info>,
    #[account(mut, seeds = [CONFIG_SEED], bump = config.bump)]
    pub config: Box<Account<'info, Config>>,
    #[account(mut, seeds = [HOLDER_SEED, holder.owner.as_ref()], bump = holder.bump, has_one = payer @ E::WrongRecipient)]
    pub holder: Box<Account<'info, Holder>>,
    /// CHECK: who paid the holder record's rent
    #[account(mut)]
    pub payer: UncheckedAccount<'info>,
}

#[derive(Accounts)]
pub struct CloseEpoch<'info> {
    pub admin: Signer<'info>,
    #[account(mut, seeds = [CONFIG_SEED], bump = config.bump, has_one = admin @ E::NotAdmin)]
    pub config: Box<Account<'info, Config>>,
    #[account(mut, seeds = [EPOCH_SEED, epoch.notary.as_ref(), &epoch.n.to_le_bytes()], bump = epoch.bump, has_one = payer @ E::WrongRecipient)]
    pub epoch: Account<'info, Epoch>,
    /// CHECK: who paid the epoch's rent
    #[account(mut)]
    pub payer: UncheckedAccount<'info>,
}

#[derive(Accounts)]
pub struct CloseMeasurement<'info> {
    pub admin: Signer<'info>,
    #[account(mut, seeds = [CONFIG_SEED], bump = config.bump, has_one = admin @ E::NotAdmin)]
    pub config: Box<Account<'info, Config>>,
    #[account(mut, seeds = [MEASUREMENT_SEED, measurement.digest.as_ref()], bump = measurement.bump, has_one = payer @ E::WrongRecipient)]
    pub measurement: Account<'info, Measurement>,
    /// CHECK: who paid the measurement's rent
    #[account(mut)]
    pub payer: UncheckedAccount<'info>,
}

#[derive(Accounts)]
pub struct CloseConfig<'info> {
    pub admin: Signer<'info>,
    #[account(mut, seeds = [CONFIG_SEED], bump = config.bump, has_one = admin @ E::NotAdmin, has_one = dev @ E::WrongRecipient)]
    pub config: Box<Account<'info, Config>>,
    #[account(mut, seeds = [POOL_SEED, &[POOL_WITNESS]], bump = witness_pool.bump)]
    pub witness_pool: Account<'info, Pool>,
    #[account(mut, seeds = [POOL_SEED, &[POOL_FIDELITY]], bump = fidelity.bump)]
    pub fidelity: Account<'info, Pool>,
    #[account(mut, seeds = [POOL_SEED, &[POOL_TREASURY]], bump = treasury.bump)]
    pub treasury: Account<'info, Pool>,
    /// CHECK: the config's dev
    #[account(mut)]
    pub dev: UncheckedAccount<'info>,
}
