//! Accounts, parameters with their hard caps, events and the `verify` return data (CONTRACT §1, §2).

use anchor_lang::prelude::*;

use crate::errors::ApostilleError;

pub const CONFIG_SEED: &[u8] = b"config";
pub const POOL_SEED: &[u8] = b"pool";
pub const NOTARY_SEED: &[u8] = b"notary";
pub const MEASUREMENT_SEED: &[u8] = b"measurement";
pub const EPOCH_SEED: &[u8] = b"epoch";
pub const WITNESS_SEED: &[u8] = b"witness";
pub const TAB_SEED: &[u8] = b"tab";
pub const HOLDER_SEED: &[u8] = b"holder";

pub const BPS: u64 = 10_000;
pub const LAMPORTS: u64 = 1_000_000_000;

/// Pool kinds, the second seed of `["pool", kind]` (the ops share goes to the settling notary's own account: its bond, then its ops
/// earnings).
pub const POOL_WITNESS: u8 = 1;
pub const POOL_FIDELITY: u8 = 2;
pub const POOL_TREASURY: u8 = 3;

/// The BatchLog ring (last batches of a notary, one-hop verify) and the cosign ring (who cosigned the most recent batches).
/// (`bench`: the quick floors with the launch ring, for measuring fold_epoch at launch size: test/fold.mjs)
#[cfg(any(not(feature = "quick"), feature = "bench"))]
pub const RING: usize = 1024;
#[cfg(all(feature = "quick", not(feature = "bench")))]
pub const RING: usize = 16;
#[cfg(any(not(feature = "quick"), feature = "bench"))]
pub const CRING: usize = 64;
#[cfg(all(feature = "quick", not(feature = "bench")))]
pub const CRING: usize = 8;
pub const ENTRY_LEN: usize = 96;
pub const CENTRY_LEN: usize = 120;
/// Header after the 8-byte discriminator: notary 32, ring_len u32, cring_len u32, reserved 24.
pub const LOG_HEADER: usize = 64;
pub const fn batch_log_space() -> usize {
    8 + LOG_HEADER + RING * ENTRY_LEN + CRING * CENTRY_LEN
}
/// Cosigners remembered per batch (dedupe); more cosigns than this are refused, the count saturates here.
pub const COSIGN_SLOTS: usize = 16;
pub const VOUCH_SLOTS: usize = 32;
pub const METER_SLOTS: usize = 4;
/// FZ-17: a notary's unspent reservation on a tab is at most this many calls' worth (at min(tab fee, config fee)).
pub const RESERVE_MAX_CALLS: u64 = 500;

/// Window floors: the launch build's, and the quick test build's (so the suite runs every window in seconds).
#[cfg(not(feature = "quick"))]
pub const MIN_WINDOW: u64 = 150;
#[cfg(feature = "quick")]
pub const MIN_WINDOW: u64 = 2;
#[cfg(not(feature = "quick"))]
pub const MIN_NOTICE: u64 = 9_000;
#[cfg(feature = "quick")]
pub const MIN_NOTICE: u64 = 2;
#[cfg(not(feature = "quick"))]
pub const MIN_EPOCH: u32 = 64;
#[cfg(feature = "quick")]
pub const MIN_EPOCH: u32 = 2;
/// Batches per epoch at init (AP-30: at most RING / 2 so a ring slot is folded before it is reused).
#[cfg(any(not(feature = "quick"), feature = "bench"))]
pub const EPOCH_AT_INIT: u32 = 512;
#[cfg(all(feature = "quick", not(feature = "bench")))]
pub const EPOCH_AT_INIT: u32 = 4;

/// Notary status.
pub const N_PROPOSED: u8 = 0;
pub const N_ACTIVE: u8 = 1;
pub const N_RETIRED: u8 = 2;
pub const N_FAULTED: u8 = 3;
/// Measurement status.
pub const M_PROPOSED: u8 = 0;
pub const M_ACTIVE: u8 = 1;
pub const M_RETIRED: u8 = 2;
/// Grades.
pub const GRADE_B: u8 = 0;
pub const GRADE_A: u8 = 1;
pub const GRADE_A_PLUS: u8 = 2;
/// Fault kinds.
pub const FAULT_OMISSION: u8 = 1;
pub const FAULT_LATE: u8 = 2;
pub const FAULT_EQUIVOCATION: u8 = 3;
/// Paused bits.
pub const PAUSE_TABS: u8 = 1;
pub const PAUSE_WITNESSES: u8 = 2;

#[derive(AnchorSerialize, AnchorDeserialize, Clone, Copy, PartialEq, Eq, Debug, InitSpace)]
pub struct Params {
    /// Lamports per paid call (snapshotted into a tab at open; a later rise never reaches an open tab).
    pub fee_per_call: u64,
    pub ops_bps: u16,
    pub witness_bps: u16,
    pub fidelity_bps: u16,
    pub treasury_bps: u16,
    /// Holder-exempt calls per tab per day.
    pub exempt_quota: u32,
    /// Whole $APOSTILLE a tab owner holds for the exemption (times 10^decimals on chain).
    pub holder_min: u64,
    /// Slots an exemption lasts after `refresh_exempt`.
    pub exempt_slots: u64,
    /// The "day" of daily caps, quotas and ops draws, in slots.
    pub day_slots: u64,
    pub min_tab_deposit: u64,
    pub max_tab_deposit: u64,
    /// Lamports one settle may move from one tab.
    pub max_settle: u64,
    pub close_delay: u64,
    /// Informational for the gateway: a batch every `batch_slots` or at `max_leaves` (A2-01: not enforced on chain; tiny batches earn
    /// witnesses nothing extra since the AP-26 budget comes from settled fees).
    pub batch_slots: u64,
    pub max_leaves: u32,
    /// Snapshotted into a notary at `propose_notary`.
    pub max_merge_slots: u64,
    /// AP-16: cosigns open `cosign_delay` slots after the post; the sample index derives from the hash of that slot (SlotHashes), which
    /// the notary cannot know when it builds the batch. The window stays inside SlotHashes' 512 slots.
    pub cosign_delay: u64,
    pub cosign_window: u64,
    /// AP-26: the witness share of the fees a notary settles accrues to that notary; each batch it posts takes everything accrued since
    /// its previous batch as the batch's witness budget, split equally among its first `cosign_k` cosigners. A batch posted when
    /// nothing was settled pays witnesses nothing; what a batch's cosigners leave unearned returns to the notary's accrual when its
    /// cosign entry is reused.
    pub cosign_k: u8,
    pub witness_quorum: u8,
    /// Batches per epoch, snapshotted into a notary at `propose_notary`.
    pub epoch_batches: u32,
    pub measurement_delay: u64,
    pub notary_delay: u64,
    pub vouch_quorum: u8,
    pub fault_bps: u16,
    pub fault_cap: u64,
    /// AP-14: a notary's ops share fills its bond up to this first (then its ops earnings). On a fault the bond and the unwithdrawn
    /// ops earnings go into the Fidelity Fund, and the bounty is min(fault_cap, fund * fault_bps, bond + earnings): no fault ever
    /// shrinks the fund, and a notary with no bond yields no bounty.
    pub bond_target: u64,
    /// Slots after `retire_notary` before its bond can be withdrawn.
    pub unbond_slots: u64,
    /// A2-07: a retired notary settles only this many slots after retiring; then its meter slots can be freed (`free_meter`).
    pub retire_settle_slots: u64,
    /// AP-15: the least bond a witness registers with.
    pub witness_bond: u64,
    /// Slots between a witness's `request_leave` and its bond coming back.
    pub witness_unbond: u64,
    /// A vouch counts only from a witness with at least this bond and (unless genesis) at least this age in slots.
    pub vouch_min_bond: u64,
    pub vouch_age: u64,
    /// A vouch weighs min(bond, vouch_weight_cap); grade A needs `vouch_quorum` vouches weighing `vouch_quorum_bond` in all.
    pub vouch_weight_cap: u64,
    pub vouch_quorum_bond: u64,
}

impl Params {
    pub fn launch() -> Self {
        Params {
            fee_per_call: 50_000,
            ops_bps: 5_500,
            witness_bps: 1_500,
            fidelity_bps: 2_000,
            treasury_bps: 1_000,
            exempt_quota: 2_000,
            holder_min: 1_000_000,
            exempt_slots: 216_000,
            day_slots: 216_000,
            min_tab_deposit: 1_000_000,
            max_tab_deposit: 100 * LAMPORTS,
            max_settle: LAMPORTS,
            close_delay: 9_000,
            batch_slots: 150,
            max_leaves: 4_096,
            max_merge_slots: 600,
            cosign_delay: 2,
            cosign_window: 450,
            cosign_k: 7,
            witness_quorum: 3,
            epoch_batches: EPOCH_AT_INIT,
            measurement_delay: 216_000,
            notary_delay: 9_000,
            vouch_quorum: 2,
            fault_bps: 1_000,
            fault_cap: 10 * LAMPORTS,
            bond_target: 2 * LAMPORTS,
            unbond_slots: 432_000,
            retire_settle_slots: 9_000,
            witness_bond: LAMPORTS / 10,
            witness_unbond: 216_000,
            vouch_min_bond: LAMPORTS / 10,
            vouch_age: 432_000,
            vouch_weight_cap: LAMPORTS,
            vouch_quorum_bond: LAMPORTS / 5,
        }
    }

    /// The hard caps (CONTRACT §2). Every `set_params` passes through here.
    pub fn check(&self) -> Result<()> {
        let split = self.ops_bps as u64 + self.witness_bps as u64 + self.fidelity_bps as u64 + self.treasury_bps as u64;
        let ok = self.fee_per_call <= 5_000_000
            && split == BPS
            && self.fidelity_bps >= 1_000
            && self.witness_bps >= 500
            && self.treasury_bps <= 2_000
            && self.exempt_quota <= 100_000
            && self.holder_min >= 1
            && (MIN_WINDOW..=1_512_000).contains(&self.exempt_slots)
            && (MIN_WINDOW..=1_512_000).contains(&self.day_slots)
            && self.min_tab_deposit <= self.max_tab_deposit
            && self.max_tab_deposit <= 1_000 * LAMPORTS
            && self.max_settle >= self.fee_per_call.max(1)
            && self.max_settle <= 100 * LAMPORTS
            && (MIN_WINDOW..=216_000).contains(&self.close_delay)
            && (1..=216_000).contains(&self.batch_slots)
            && (1..=16_384).contains(&self.max_leaves)
            && (MIN_WINDOW..=216_000).contains(&self.max_merge_slots)
            && (1..=32).contains(&self.cosign_delay)
            && (MIN_WINDOW..=480).contains(&self.cosign_window)
            && self.cosign_delay < self.cosign_window
            && (1..=COSIGN_SLOTS as u8).contains(&self.cosign_k)
            && (1..=COSIGN_SLOTS as u8).contains(&self.witness_quorum)
            && (MIN_EPOCH..=(RING as u32) / 2).contains(&self.epoch_batches)
            && (MIN_NOTICE..=1_512_000).contains(&self.measurement_delay)
            && (MIN_NOTICE..=1_512_000).contains(&self.notary_delay)
            && (1..=VOUCH_SLOTS as u8).contains(&self.vouch_quorum)
            && (1..=BPS as u16).contains(&self.fault_bps)
            && self.fault_bps <= 2_500
            && self.fault_cap >= LAMPORTS / 10
            && self.fault_cap <= 100 * LAMPORTS
            && (LAMPORTS / 10..=100 * LAMPORTS).contains(&self.bond_target)
            && (MIN_NOTICE..=3_024_000).contains(&self.unbond_slots)
            && (MIN_WINDOW..=216_000).contains(&self.retire_settle_slots)
            && (LAMPORTS / 100..=10 * LAMPORTS).contains(&self.witness_bond)
            && (MIN_NOTICE..=3_024_000).contains(&self.witness_unbond)
            && self.vouch_min_bond >= self.witness_bond
            && self.vouch_age <= 3_024_000
            && (self.vouch_min_bond..=100 * LAMPORTS).contains(&self.vouch_weight_cap)
            && self.vouch_quorum_bond >= self.vouch_min_bond
            && self.vouch_quorum_bond <= self.vouch_weight_cap * VOUCH_SLOTS as u64;
        require!(ok, ApostilleError::BadParams);
        Ok(())
    }
}

#[derive(AnchorSerialize, AnchorDeserialize, Clone, Copy, PartialEq, Eq, Debug, Default, InitSpace)]
pub struct Counters {
    pub calls_paid: u64,
    pub calls_exempt: u64,
    pub tokens_in: u64,
    pub tokens_out: u64,
    pub fees_settled: u64,
    pub batches: u64,
    pub leaves: u64,
    pub epochs: u64,
    pub cosigns: u64,
    pub faults: u64,
    pub bounties_paid: u64,
    pub witness_paid: u64,
    pub bonds_forfeited: u64,
    pub tabs_open: u64,
    pub tabs_total: u64,
}

/// Live accounts per kind: `close_config` needs every one of them closed (so the program owns nothing after it).
#[derive(AnchorSerialize, AnchorDeserialize, Clone, Copy, PartialEq, Eq, Debug, Default, InitSpace)]
pub struct Live {
    pub notaries: u32,
    pub measurements: u32,
    pub witnesses: u32,
    pub epochs: u64,
    pub holders: u64,
}

#[account]
#[derive(InitSpace)]
pub struct Config {
    pub admin: Pubkey,
    /// Where `withdraw_treasury` and the closing sweep send lamports (the dev at init).
    pub dev: Pubkey,
    /// $APOSTILLE (zero until `set_root_mint`, which runs once).
    pub root_mint: Pubkey,
    pub root_decimals: u8,
    /// A2-09: the cluster's genesis hash, inside every signed promise, head and settle message.
    pub domain: [u8; 32],
    pub params: Params,
    pub counters: Counters,
    pub live: Live,
    /// Next indexes handed out.
    pub notary_seq: u16,
    pub witness_seq: u32,
    pub paused: u8,
    pub closing: bool,
    /// AP-15 launch trust point: a grade A quorum must include a genesis witness while this is true; `end_genesis` turns it off
    /// for good.
    pub genesis_required: bool,
    pub bump: u8,
    /// witness pool, Fidelity Fund, treasury
    pub pool_bumps: [u8; 3],
}

/// `["pool", kind]`: witness pool (1), Fidelity Fund (2), treasury (3). Free lamports = lamports - rent - owed.
#[account]
#[derive(InitSpace)]
pub struct Pool {
    pub kind: u8,
    pub bump: u8,
    /// Lamports credited to witnesses and not claimed yet (witness pool only).
    pub owed: u64,
    pub inflow: u64,
    pub outflow: u64,
}

/// `["measurement", digest]`: a reproducible enclave build. `digest` is the §5 measurement digest (platform measurement registers).
#[account]
#[derive(InitSpace)]
pub struct Measurement {
    pub digest: [u8; 32],
    /// 1 TDX, 2 SEV-SNP.
    pub platform: u8,
    pub source_commit: [u8; 20],
    pub build_hash: [u8; 32],
    pub proposed_slot: u64,
    pub active_after_slot: u64,
    pub status: u8,
    pub payer: Pubkey,
    pub bump: u8,
}

/// `["notary", key]`: one enclave signing key (or the Grade B server key).
#[account]
#[derive(InitSpace)]
pub struct Notary {
    pub key: Pubkey,
    pub index: u16,
    pub grade: u8,
    pub status: u8,
    /// Zero for Grade B.
    pub measurement: [u8; 32],
    pub quote_hash: [u8; 32],
    pub ops_payer: Pubkey,
    pub batch_log: Pubkey,
    pub payer: Pubkey,
    pub proposed_slot: u64,
    pub activate_after_slot: u64,
    pub activated_slot: u64,
    pub next_seq: u64,
    pub epochs_folded: u64,
    pub epoch_batches: u32,
    pub max_merge_slots: u64,
    pub leaves: u64,
    pub retired_slot: u64,
    pub last_post_slot: u64,
    /// A2-18: the slot of the last batch posted with a zero witness budget
    pub last_free_post_slot: u64,
    /// AP-26: witness-pool lamports from this notary's settles not yet assigned to a batch's witness budget.
    pub witness_accrued: u64,
    /// AP-14: lamports held in this account above rent = bond + ops_earned. The ops share of every settle fills the bond up to
    /// `bond_target`, then ops_earned (drawn by the ops payer). A fault moves both into the Fidelity Fund.
    pub bond: u64,
    pub ops_earned: u64,
    pub fault_kind: u8,
    pub fault_seq: u64,
    pub fault_slot: u64,
    pub vouch_n: u8,
    pub vouch_weight: u64,
    pub vouch_genesis: bool,
    pub vouchers: [u32; VOUCH_SLOTS],
    pub bump: u8,
}

/// The ring of a notary's batches, created by the client (`SystemProgram.createAccount`, owner = this program, space
/// `batch_log_space()`) and bound at `propose_notary`. Only the header is typed; entries are read and written by `log.rs`.
#[account(zero_copy)]
#[derive(InitSpace)]
pub struct BatchLog {
    pub notary: Pubkey,
    pub ring_len: u32,
    pub cring_len: u32,
    pub reserved: [u8; 24],
}

/// `["epoch", notary, n u64]`: the RFC 6962 root over the batch leaves of seqs [n*E, (n+1)*E).
#[account]
#[derive(InitSpace)]
pub struct Epoch {
    pub notary: Pubkey,
    pub n: u64,
    pub root: [u8; 32],
    pub first_seq: u64,
    pub count: u32,
    pub folded_slot: u64,
    pub payer: Pubkey,
    pub bump: u8,
}

/// `["witness", key]`: an independent witness. Rent is its only deposit.
#[account]
#[derive(InitSpace)]
pub struct Witness {
    pub key: Pubkey,
    /// Receives `claim_witness` and the account's rent at close.
    pub owner: Pubkey,
    pub index: u32,
    pub earned: u64,
    pub claimed: u64,
    pub cosigns: u64,
    pub vouches: u32,
    pub registered_slot: u64,
    /// AP-15: the witness's bond, held in this account above rent (back to the owner `witness_unbond` slots after `request_leave`).
    pub bond: u64,
    /// A launch witness named by the admin (counts for the genesis quorum rule, no age needed).
    pub genesis: bool,
    /// 0 = serving; else the slot from which `close_witness` by its key returns the bond.
    pub leave_at: u64,
    pub bump: u8,
}

/// A notary's cumulative meter on a tab (CONTRACT §8): settles carry cumulative counts, so a replay moves nothing.
#[derive(AnchorSerialize, AnchorDeserialize, Clone, Copy, PartialEq, Eq, Debug, Default, InitSpace)]
pub struct Meter {
    /// notary index + 1 (0 = empty slot)
    pub notary: u32,
    pub paid: u64,
    pub exempt: u64,
    pub tokens_in: u64,
    pub tokens_out: u64,
    /// A2-04/A2-16: lamports of the deposit this notary reserved (cumulative, `reserve`); it settles at most `reserved - charged`
    pub reserved: u64,
    /// lamports this notary settled from the tab
    pub charged: u64,
}

impl Meter {
    pub fn unspent(&self) -> u64 {
        self.reserved.saturating_sub(self.charged)
    }
}

/// `["tab", owner, id u64]`: a prepaid tab in SOL. Lamports = rent + deposit - settled, always.
#[account]
#[derive(InitSpace)]
pub struct Tab {
    pub owner: Pubkey,
    pub id: u64,
    /// Zero = SOL (USDC vaults are phase 1.5).
    pub mint: Pubkey,
    pub deposit: u64,
    pub settled: u64,
    /// Lamports per call, snapshotted at open (a settle charges min(this, the config's)).
    pub fee: u64,
    /// sha256(session public key): the gateway checks tab tokens against it.
    pub session_key_hash: [u8; 32],
    /// A2-19: lamports notaries may RESERVE per day (taken at `reserve`; a settle inside a reservation ignores a cap lowered later).
    pub daily_cap: u64,
    pub day: u64,
    /// lamports reserved today
    pub spent_today: u64,
    /// AP-11: only notaries of at least this grade settle this tab (chosen at open; 1 = A by default in clients once A exists).
    pub min_grade: u8,
    /// 0 = open; else the slot from which `close_tab` runs.
    pub close_at: u64,
    pub opened_slot: u64,
    pub meters: [Meter; METER_SLOTS],
    pub bump: u8,
}

/// `["holder", owner]`: one owner's holder exemption (AP-13: one bag, one quota): the tab it applies to, until when, and today's use.
#[account]
#[derive(InitSpace)]
pub struct Holder {
    pub owner: Pubkey,
    pub tab: Pubkey,
    pub until_slot: u64,
    pub day: u64,
    pub used_today: u32,
    pub payer: Pubkey,
    pub bump: u8,
}

/// THE STABLE EXTERNAL INTERFACE (CONTRACT §3): what `verify` returns as return data. Borsh, every field fixed-size, so every offset
/// is fixed (test/vectors.json `interface.verify_result`). Rules: any change of these bytes bumps `version`; new fields go only at
/// the end. Other programs read this (and `NotaryStatus`), never the offsets of Apostille's accounts.
pub const VERIFY_RESULT_VERSION: u8 = 2;
#[derive(AnchorSerialize, AnchorDeserialize, Clone, PartialEq, Eq, Debug)]
pub struct VerifyResult {
    pub version: u8,
    pub leaf: [u8; 32],
    /// The notary's on-chain grade (0 B, 1 A, 2 A+).
    pub grade: u8,
    pub notary: Pubkey,
    pub notary_index: u16,
    /// 1 active, 2 retired, 3 faulted (at the time of this verify)
    pub notary_status: u8,
    pub notary_faulted: bool,
    /// The seq from which the notary's batches are void; u64::MAX when it is not faulted.
    pub notary_fault_seq: u64,
    pub batch_seq: u64,
    pub leaf_index: u32,
    pub batch_size: u32,
    pub after_slot: u64,
    /// The slot the batch was posted in.
    pub before_slot: u64,
    /// true when the proof went through an epoch root (the batch left the ring).
    pub via_epoch: bool,
    pub witnesses: u8,
    pub witnessed: bool,
    /// A2-18: the batch's witness budget (lamports; 0 when unknown or nothing was settled before it).
    pub witness_budget: u64,
    /// h0 = 32 zero bytes, h(i+1) = sha256(h(i) || witness pubkey) in cosign order (FZ-04; also inside the batch leaf).
    pub signers_hash: [u8; 32],
    /// The sum of the cosigners' bonds when they cosigned (FZ-08; 0 through an epoch). The quorum's security is the capital of the
    /// witnesses' bonds: a consumer sets its own policy on it.
    pub signers_bond: u64,
    /// The cosigners' witness indexes are known while the cosign ring holds the batch: `signers[..signers_n]`, the rest zero.
    pub signers_known: bool,
    pub signers_n: u8,
    pub signers: [u32; COSIGN_SLOTS],
    pub provider_id: u16,
    pub endpoint_id: u16,
    /// sha256 of the model strings' bytes.
    pub model_requested_hash: [u8; 32],
    pub model_reported_hash: [u8; 32],
    pub request_commit: [u8; 32],
    pub response_commit: [u8; 32],
    pub usage_in: u32,
    pub usage_out: u32,
    pub tab: Pubkey,
    pub flags: u16,
}

/// THE STABLE EXTERNAL INTERFACE: what `notary_status` returns as return data (fixed offsets: vectors `interface.notary_status`).
/// The same rules as `VerifyResult`.
pub const NOTARY_STATUS_VERSION: u8 = 1;
#[derive(AnchorSerialize, AnchorDeserialize, Clone, PartialEq, Eq, Debug)]
pub struct NotaryStatus {
    pub version: u8,
    pub notary: Pubkey,
    pub index: u16,
    pub grade: u8,
    /// 0 proposed, 1 active, 2 retired, 3 faulted
    pub status: u8,
    pub faulted: bool,
    /// The seq from which its batches are void; u64::MAX when it is not faulted.
    pub fault_seq: u64,
    pub fault_slot: u64,
    /// 0 none, 1 omission, 2 late, 3 equivocation
    pub fault_kind: u8,
    pub next_seq: u64,
    pub activated_slot: u64,
    pub retired_slot: u64,
}

/// A batch that left the ring, shown through its epoch (FZ-10: the fault proofs take it; `path` = the batch leaf's path in the epoch).
#[derive(AnchorSerialize, AnchorDeserialize, Clone, PartialEq, Eq, Debug)]
pub struct OldBatch {
    pub root: [u8; 32],
    pub size: u32,
    pub posted_slot: u64,
    pub cosigns: u8,
    pub signers_hash: [u8; 32],
    pub path: Vec<[u8; 32]>,
}

/// An epoch hop for `verify` when the batch has left the ring.
#[derive(AnchorSerialize, AnchorDeserialize, Clone, PartialEq, Eq, Debug)]
pub struct EpochProof {
    pub batch_size: u32,
    pub posted_slot: u64,
    pub cosigns: u8,
    pub signers_hash: [u8; 32],
    pub path: Vec<[u8; 32]>,
}

#[event]
pub struct ConfigInit {
    pub admin: Pubkey,
    pub dev: Pubkey,
}
#[event]
pub struct ParamsSet {
    pub params: Params,
}
#[event]
pub struct MeasurementEvent {
    pub digest: [u8; 32],
    /// 0 proposed, 1 activated, 2 retired, 3 closed
    pub action: u8,
    pub platform: u8,
    pub active_after_slot: u64,
}
#[event]
pub struct NotaryEvent {
    pub notary: Pubkey,
    pub index: u16,
    /// 0 proposed, 1 vouched, 2 activated, 3 retired, 4 closed
    pub action: u8,
    pub grade: u8,
    pub measurement: [u8; 32],
    pub witness: Pubkey,
    pub slot: u64,
}
#[event]
pub struct BatchPosted {
    pub notary: Pubkey,
    pub seq: u64,
    pub root: [u8; 32],
    pub size: u32,
    pub first_after_slot: u64,
    pub last_after_slot: u64,
    pub slot: u64,
}
#[event]
pub struct Cosigned {
    pub notary: Pubkey,
    pub seq: u64,
    pub witness: Pubkey,
    pub cosigns: u8,
    pub credit: u64,
}
#[event]
pub struct EpochFolded {
    pub notary: Pubkey,
    pub n: u64,
    pub root: [u8; 32],
    pub first_seq: u64,
    pub count: u32,
}
#[event]
pub struct FaultProven {
    pub notary: Pubkey,
    pub kind: u8,
    pub seq: u64,
    pub prover: Pubkey,
    pub recipient: Pubkey,
    /// the notary's bond and unwithdrawn ops earnings moved into the Fidelity Fund
    pub forfeited: u64,
    /// paid to the recipient from the Fund: min(fault_cap, fund * fault_bps, forfeited)
    pub bounty: u64,
}
#[event]
pub struct NotaryMoney {
    pub notary: Pubkey,
    /// 0 ops share in (bond part / ops part), 1 ops drawn, 2 bond withdrawn
    pub action: u8,
    pub bond: u64,
    pub ops: u64,
}
#[event]
pub struct Verified {
    pub notary: Pubkey,
    pub seq: u64,
    pub leaf: [u8; 32],
    pub via_epoch: bool,
}
#[event]
pub struct WitnessEvent {
    pub witness: Pubkey,
    pub owner: Pubkey,
    pub index: u32,
    /// 0 registered, 1 claimed, 2 closed, 3 leave requested, 4 made genesis
    pub action: u8,
    pub lamports: u64,
}
#[event]
pub struct TabEvent {
    pub tab: Pubkey,
    pub owner: Pubkey,
    pub id: u64,
    /// 0 opened, 1 topped up, 2 set, 3 exempt refreshed (lamports = until slot), 4 close requested, 5 closed
    pub action: u8,
    pub lamports: u64,
    pub slot: u64,
}
#[event]
pub struct Reserved {
    pub tab: Pubkey,
    pub notary: Pubkey,
    pub reserved: u64,
    pub added: u64,
}
#[event]
pub struct Settled {
    pub tab: Pubkey,
    pub notary: Pubkey,
    pub calls: u64,
    pub amount: u64,
    pub exempt: u64,
    /// A2-02/03: exempt calls not admitted (no fresh holder record on this tab, or over today's quota): dropped, never blocking.
    pub exempt_dropped: u64,
    pub tokens_in: u64,
    pub tokens_out: u64,
    pub unsettled_calls: u64,
    pub meter_root: [u8; 32],
}
#[event]
pub struct PoolMoved {
    pub kind: u8,
    /// 1 treasury withdrawal, 2 closing sweep
    pub action: u8,
    pub to: Pubkey,
    pub lamports: u64,
}
