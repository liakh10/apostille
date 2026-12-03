//! An example Apostille consumer: a bounty that pays only for the FIRST sealed answer to its question, and only if that answer is the
//! expected verdict.
//!
//! The creator escrows lamports with a policy: the question's request commit (the creator publishes the canonical request and the
//! salt, so every call of it has this one request_commit), the exact model that must have answered (sha256 of the model string the
//! provider reported), the least grade and witness cosigns, the verdict (the response's first text field, exactly), a challenge window
//! in slots, and, only for models that accept it, `"temperature":0` in the request (Claude 5.5 models refuse `temperature`, so the
//! flag is off by default).
//!
//! Resampling until a yes does not pay (A2-12): the earliest receipt of this request_commit in the log decides, by (after_slot, leaf)
//! (A2-21: one order across notaries; a notary's own batch seq is not comparable with another's). `submit` (the claimer whose own tab paid the call, AP-31) opens a receipt: it stages the canonical request and response and
//! reveals the salt, so both commits are checked and the verdict read. `contest` (anyone) shows an earlier receipt of the same
//! request_commit with its proof only: it needs no plaintext, and an unopened answer never pays; the claimer's `submit` of that same
//! receipt opens it (A2-20: nobody voids a yes by showing it first). During the window the earliest receipt shown replaces the current
//! one; after it, `finish` pays the claimer if the earliest receipt is an opened yes, else returns the escrow to the creator. If no
//! receipt is ever shown, the creator takes the escrow back after `deadline_slots` (`cancel`, A2-21). Every receipt is checked by CPI into `apostille::verify`, and its return data is read straight from the runtime with
//! its program id checked.
//! `check` runs the same CPI without money and logs what came back (the lab uses it).
//!
//! Copy this pattern: never trust return data without checking its program id (Anchor's `Return::get` does not), and pass the
//! Apostille program as the program you CPI (Anchor's CPI helper pins its id).

use anchor_lang::prelude::*;
use anchor_lang::solana_program::program::get_return_data;
use apostille::state::{EpochProof, VerifyResult};

pub const STAGE_MAX: u32 = 10_000;
pub const VERDICT_MAX: usize = 32;
pub const TAG_RESP: &[u8] = b"APOSTILLE-RESP-1";
pub const TAG_REQ: &[u8] = b"APOSTILLE-REQ-1";
pub const WINDOW_MIN: u64 = 2;

/// `"key":value` present as a JSON member: the quoted key not preceded by a backslash, followed by `,` or `}` after the value.
fn has_member(json: &[u8], member: &[u8]) -> bool {
    json.windows(member.len() + 1)
        .enumerate()
        .any(|(i, w)| &w[..member.len()] == member && (w[member.len()] == b',' || w[member.len()] == b'}') && (i == 0 || json[i - 1] != b'\\'))
}

/// The value of the first `"text":"…"` member, exactly (no escape sequence allowed in a verdict).
fn first_text(json: &[u8]) -> Option<&[u8]> {
    let key = b"\"text\":\"";
    let at = json.windows(key.len()).position(|w| w == key)? + key.len();
    let end = json[at..].iter().position(|&c| c == b'"' || c == b'\\')?;
    (json[at + end] == b'"').then(|| &json[at..at + end])
}

declare_id!("HEP4psQTmkaLoG4DRwcnFAGHET5y4Teeni21u2FoWxYz");

#[error_code]
pub enum ConsumerError {
    #[msg("no return data from the Apostille program")]
    NoReturn,
    #[msg("the receipt does not meet this bounty's policy")]
    Policy,
    #[msg("the sealed call was not paid from the claimer's own tab")]
    NotClaimersTab,
    #[msg("the staged response does not match the receipt's response commit")]
    WrongResponse,
    #[msg("the response does not carry the expected verdict")]
    NoVerdict,
    #[msg("stage size or write out of range")]
    BadStage,
    #[msg("the challenge window is over")]
    WindowOver,
    #[msg("the challenge window is still open")]
    WindowOpen,
    #[msg("not earlier than the receipt already shown")]
    NotEarlier,
    #[msg("the receipt is older than the bounty")]
    BeforeBounty,
    #[msg("a receipt was shown, or the deadline has not passed")]
    NotCancellable,
}

fn verify_cpi<'info>(
    apostille: &AccountInfo<'info>,
    config: &AccountInfo<'info>,
    notary: &AccountInfo<'info>,
    batch_log: &AccountInfo<'info>,
    epoch: Option<AccountInfo<'info>>,
    witnesses: &[AccountInfo<'info>],
    receipt: Vec<u8>,
    proof: Vec<[u8; 32]>,
    epoch_proof: Option<EpochProof>,
) -> Result<VerifyResult> {
    let accounts = apostille::cpi::accounts::Verify { config: config.clone(), notary: notary.clone(), batch_log: batch_log.clone(), epoch };
    let ctx = CpiContext::new(apostille.key(), accounts).with_remaining_accounts(witnesses.to_vec());
    apostille::cpi::verify(ctx, receipt, proof, epoch_proof)?;
    let (program, data) = get_return_data().ok_or(ConsumerError::NoReturn)?;
    require_keys_eq!(program, apostille::ID, ConsumerError::NoReturn);
    Ok(VerifyResult::try_from_slice(&data).map_err(|_| ConsumerError::NoReturn)?)
}

#[program]
pub mod consumer {
    use super::*;

    /// `verdict`: the exact first text field of a paying answer (1..=32 bytes, e.g. `YES`). `window_slots`: the challenge window, counted
    /// from the first receipt shown (set it above the notary's merge window so earlier calls are on chain in time).
    #[allow(clippy::too_many_arguments)]
    /// `deadline_slots`: if no receipt was shown this long after the opening, the creator may `cancel`.
    pub fn open_bounty(ctx: Context<OpenBounty>, id: u64, model_hash: [u8; 32], min_grade: u8, min_witnesses: u8, request_commit: [u8; 32], verdict: Vec<u8>, require_temperature_zero: bool, window_slots: u64, deadline_slots: u64, lamports: u64) -> Result<()> {
        require!(!verdict.is_empty() && verdict.len() <= VERDICT_MAX && window_slots >= WINDOW_MIN && deadline_slots >= window_slots, ConsumerError::Policy);
        anchor_lang::system_program::transfer(
            CpiContext::new(ctx.accounts.system_program.key(), anchor_lang::system_program::Transfer { from: ctx.accounts.creator.to_account_info(), to: ctx.accounts.bounty.to_account_info() }),
            lamports,
        )?;
        let b = &mut ctx.accounts.bounty;
        b.creator = ctx.accounts.creator.key();
        b.id = id;
        b.model_hash = model_hash;
        b.min_grade = min_grade;
        b.min_witnesses = min_witnesses;
        b.request_commit = request_commit;
        b.verdict_len = verdict.len() as u8;
        b.verdict[..verdict.len()].copy_from_slice(&verdict);
        b.require_temperature_zero = require_temperature_zero;
        b.window_slots = window_slots;
        b.deadline_slots = deadline_slots;
        b.opened_slot = Clock::get()?.slot;
        b.lamports = lamports;
        b.bump = ctx.bumps.bounty;
        Ok(())
    }

    /// A staging account for the canonical request and response of the call (request first; its rent comes back at submit).
    pub fn stage_open(ctx: Context<StageOpen>, len: u32, request_len: u32) -> Result<()> {
        require!(len >= 1 && len <= STAGE_MAX && request_len < len, ConsumerError::BadStage);
        let st = &mut ctx.accounts.stage;
        st.owner = ctx.accounts.claimer.key();
        st.request_len = request_len;
        st.data = vec![0u8; len as usize];
        Ok(())
    }

    pub fn stage_write(ctx: Context<StageWrite>, offset: u32, bytes: Vec<u8>) -> Result<()> {
        let st = &mut ctx.accounts.stage;
        let end = (offset as usize).checked_add(bytes.len()).ok_or(ConsumerError::BadStage)?;
        require!(end <= st.data.len(), ConsumerError::BadStage);
        st.data[offset as usize..end].copy_from_slice(&bytes);
        Ok(())
    }

    /// The claimer (signer, its own tab paid the call) opens a receipt of the bounty's question: staged request and response with the
    /// revealed salt. It becomes the deciding receipt if it is the earliest shown so far; its verdict is read now.
    pub fn submit<'info>(ctx: Context<'info, Submit<'info>>, receipt: Vec<u8>, proof: Vec<[u8; 32]>, epoch_proof: Option<EpochProof>, salt: [u8; 32]) -> Result<()> {
        let a = &ctx.accounts;
        let r = verify_cpi(&a.apostille.to_account_info(), &a.config, &a.notary, &a.batch_log, a.epoch.as_ref().map(|e| e.to_account_info()), ctx.remaining_accounts, receipt, proof, epoch_proof)?;
        policy(&a.bounty, &r)?;
        require!(r.tab == a.tab.key() && a.tab.owner == a.claimer.key(), ConsumerError::NotClaimersTab);
        let (req, resp) = a.stage.data.split_at(a.stage.request_len as usize);
        require!(solana_sha256_hasher::hashv(&[TAG_REQ, &salt, req]).to_bytes() == r.request_commit, ConsumerError::WrongResponse);
        require!(solana_sha256_hasher::hashv(&[TAG_RESP, &salt, resp]).to_bytes() == r.response_commit, ConsumerError::WrongResponse);
        let b = &a.bounty;
        require!(!b.require_temperature_zero || has_member(req, b"\"temperature\":0"), ConsumerError::Policy);
        let yes = first_text(resp) == Some(&b.verdict[..b.verdict_len as usize]);
        let claimer = a.claimer.key();
        take(&mut ctx.accounts.bounty, &r, yes, claimer)
    }

    /// Anyone shows an earlier receipt of the same question (receipt and proof, no plaintext): it becomes the deciding receipt, unopened,
    /// so it never pays.
    pub fn contest<'info>(ctx: Context<'info, Contest<'info>>, receipt: Vec<u8>, proof: Vec<[u8; 32]>, epoch_proof: Option<EpochProof>) -> Result<()> {
        let a = &ctx.accounts;
        let r = verify_cpi(&a.apostille.to_account_info(), &a.config, &a.notary, &a.batch_log, a.epoch.as_ref().map(|e| e.to_account_info()), ctx.remaining_accounts, receipt, proof, epoch_proof)?;
        policy(&a.bounty, &r)?;
        take(&mut ctx.accounts.bounty, &r, false, Pubkey::default())
    }

    /// After the window: the escrow to the claimer if the earliest receipt is an opened yes, else back to the creator. The bounty's
    /// rent goes back to the creator.
    pub fn finish(ctx: Context<Finish>) -> Result<()> {
        let b = &ctx.accounts.bounty;
        require!(b.shown && Clock::get()?.slot > b.first_shown_slot + b.window_slots, ConsumerError::WindowOpen);
        let to = if b.best_yes { b.best_claimer } else { b.creator };
        require_keys_eq!(ctx.accounts.payee.key(), to, ConsumerError::Policy);
        let pay = b.lamports;
        let bi = ctx.accounts.bounty.to_account_info();
        **bi.try_borrow_mut_lamports()? -= pay;
        **ctx.accounts.payee.try_borrow_mut_lamports()? += pay;
        emit!(Finished { bounty: bi.key(), paid_to: to, yes: b.best_yes, lamports: pay });
        Ok(())
    }

    /// A2-21: nobody showed a receipt by the deadline (a policy nobody can meet): the escrow and the rent back to the creator.
    pub fn cancel(ctx: Context<Cancel>) -> Result<()> {
        let b = &ctx.accounts.bounty;
        require!(!b.shown && Clock::get()?.slot > b.opened_slot + b.deadline_slots, ConsumerError::NotCancellable);
        emit!(Finished { bounty: ctx.accounts.bounty.key(), paid_to: b.creator, yes: false, lamports: b.lamports });
        Ok(())
    }

    /// The same CPI without money: logs what Apostille returned.
    pub fn check<'info>(ctx: Context<'info, Check<'info>>, receipt: Vec<u8>, proof: Vec<[u8; 32]>, epoch_proof: Option<EpochProof>) -> Result<()> {
        let a = &ctx.accounts;
        let r = verify_cpi(&a.apostille.to_account_info(), &a.config, &a.notary, &a.batch_log, a.epoch.as_ref().map(|e| e.to_account_info()), ctx.remaining_accounts, receipt, proof, epoch_proof)?;
        emit!(Checked { leaf: r.leaf, notary: r.notary, batch_seq: r.batch_seq, grade: r.grade, witnesses: r.witnesses, signers_bond: r.signers_bond, via_epoch: r.via_epoch });
        Ok(())
    }
}

/// The bounty's policy on a verified receipt: its question, model, grade, witnesses, a notary not faulted, made after the bounty.
fn policy(b: &Bounty, r: &VerifyResult) -> Result<()> {
    let ok = r.model_reported_hash == b.model_hash && r.grade >= b.min_grade && r.witnesses >= b.min_witnesses && !r.notary_faulted && b.request_commit == r.request_commit;
    require!(ok, ConsumerError::Policy);
    require!(r.after_slot >= b.opened_slot, ConsumerError::BeforeBounty);
    Ok(())
}

/// The earliest receipt shown decides: (after_slot, leaf) strictly smaller than the current one replaces it; an opened `submit` of
/// the very receipt that is the current, unopened entry opens it (A2-20).
fn take(b: &mut Bounty, r: &VerifyResult, yes: bool, claimer: Pubkey) -> Result<()> {
    let slot = Clock::get()?.slot;
    let key = (r.after_slot, r.leaf);
    let opened = claimer != Pubkey::default();
    if b.shown {
        require!(slot <= b.first_shown_slot + b.window_slots, ConsumerError::WindowOver);
        let best = (b.best_after_slot, b.best_leaf);
        let opens_same = key == best && opened && b.best_claimer == Pubkey::default();
        require!(key < best || opens_same, ConsumerError::NotEarlier);
    } else {
        b.shown = true;
        b.first_shown_slot = slot;
    }
    b.best_after_slot = r.after_slot;
    b.best_leaf = r.leaf;
    b.best_notary = r.notary;
    b.best_yes = yes;
    b.best_claimer = claimer;
    emit!(Shown { leaf: r.leaf, after_slot: r.after_slot, batch_seq: r.batch_seq, leaf_index: r.leaf_index, opened, yes });
    Ok(())
}

#[account]
#[derive(InitSpace)]
pub struct Bounty {
    pub creator: Pubkey,
    pub id: u64,
    pub model_hash: [u8; 32],
    pub min_grade: u8,
    pub min_witnesses: u8,
    pub request_commit: [u8; 32],
    pub verdict: [u8; VERDICT_MAX],
    pub verdict_len: u8,
    pub require_temperature_zero: bool,
    pub window_slots: u64,
    pub deadline_slots: u64,
    pub opened_slot: u64,
    pub lamports: u64,
    /// the deciding (earliest) receipt shown so far
    pub shown: bool,
    pub first_shown_slot: u64,
    pub best_after_slot: u64,
    pub best_leaf: [u8; 32],
    pub best_notary: Pubkey,
    pub best_yes: bool,
    pub best_claimer: Pubkey,
    pub bump: u8,
}

#[account]
pub struct Stage {
    pub owner: Pubkey,
    pub request_len: u32,
    pub data: Vec<u8>,
}

#[event]
pub struct Checked {
    pub leaf: [u8; 32],
    pub notary: Pubkey,
    pub batch_seq: u64,
    pub grade: u8,
    pub witnesses: u8,
    pub signers_bond: u64,
    pub via_epoch: bool,
}

#[event]
pub struct Shown {
    pub leaf: [u8; 32],
    pub after_slot: u64,
    pub batch_seq: u64,
    pub leaf_index: u32,
    pub opened: bool,
    pub yes: bool,
}

#[event]
pub struct Finished {
    pub bounty: Pubkey,
    pub paid_to: Pubkey,
    pub yes: bool,
    pub lamports: u64,
}

#[derive(Accounts)]
#[instruction(id: u64)]
pub struct OpenBounty<'info> {
    #[account(mut)]
    pub creator: Signer<'info>,
    #[account(init, payer = creator, space = 8 + Bounty::INIT_SPACE, seeds = [b"bounty", creator.key().as_ref(), &id.to_le_bytes()], bump)]
    pub bounty: Account<'info, Bounty>,
    pub system_program: Program<'info, System>,
}

#[derive(Accounts)]
#[instruction(len: u32, request_len: u32)]
pub struct StageOpen<'info> {
    #[account(mut)]
    pub claimer: Signer<'info>,
    /// CHECK: the bounty this stage is for (a seed only)
    pub bounty: UncheckedAccount<'info>,
    #[account(init, payer = claimer, space = 8 + 32 + 4 + 4 + len as usize, seeds = [b"stage", claimer.key().as_ref(), bounty.key().as_ref()], bump)]
    pub stage: Account<'info, Stage>,
    pub system_program: Program<'info, System>,
}

#[derive(Accounts)]
pub struct StageWrite<'info> {
    pub claimer: Signer<'info>,
    #[account(mut, constraint = stage.owner == claimer.key() @ ConsumerError::BadStage)]
    pub stage: Account<'info, Stage>,
}

#[derive(Accounts)]
pub struct Submit<'info> {
    #[account(mut)]
    pub claimer: Signer<'info>,
    /// The Apostille tab the sealed call was paid from (its owner must be the claimer).
    pub tab: Box<Account<'info, apostille::state::Tab>>,
    #[account(mut, seeds = [b"bounty", bounty.creator.as_ref(), &bounty.id.to_le_bytes()], bump = bounty.bump)]
    pub bounty: Account<'info, Bounty>,
    #[account(mut, close = claimer, seeds = [b"stage", claimer.key().as_ref(), bounty.key().as_ref()], bump)]
    pub stage: Account<'info, Stage>,
    pub apostille: Program<'info, apostille::program::Apostille>,
    /// CHECK: Apostille's config (checked by apostille::verify)
    pub config: UncheckedAccount<'info>,
    /// CHECK: the receipt's notary (checked by apostille::verify)
    pub notary: UncheckedAccount<'info>,
    /// CHECK: the notary's BatchLog (checked by apostille::verify)
    pub batch_log: UncheckedAccount<'info>,
    /// CHECK: the batch's epoch when it left the ring (checked by apostille::verify)
    pub epoch: Option<UncheckedAccount<'info>>,
}

#[derive(Accounts)]
pub struct Contest<'info> {
    #[account(mut, seeds = [b"bounty", bounty.creator.as_ref(), &bounty.id.to_le_bytes()], bump = bounty.bump)]
    pub bounty: Account<'info, Bounty>,
    pub apostille: Program<'info, apostille::program::Apostille>,
    /// CHECK: checked by apostille::verify
    pub config: UncheckedAccount<'info>,
    /// CHECK: checked by apostille::verify
    pub notary: UncheckedAccount<'info>,
    /// CHECK: checked by apostille::verify
    pub batch_log: UncheckedAccount<'info>,
    /// CHECK: checked by apostille::verify
    pub epoch: Option<UncheckedAccount<'info>>,
}

#[derive(Accounts)]
pub struct Finish<'info> {
    #[account(mut, close = creator, has_one = creator, seeds = [b"bounty", creator.key().as_ref(), &bounty.id.to_le_bytes()], bump = bounty.bump)]
    pub bounty: Account<'info, Bounty>,
    /// CHECK: the bounty's creator (gets the rent back)
    #[account(mut)]
    pub creator: UncheckedAccount<'info>,
    /// CHECK: the claimer of the deciding yes, or the creator (checked in `finish`)
    #[account(mut)]
    pub payee: UncheckedAccount<'info>,
}

#[derive(Accounts)]
pub struct Cancel<'info> {
    #[account(mut, close = creator, has_one = creator, seeds = [b"bounty", creator.key().as_ref(), &bounty.id.to_le_bytes()], bump = bounty.bump)]
    pub bounty: Account<'info, Bounty>,
    /// CHECK: the bounty's creator (gets the escrow and the rent back)
    #[account(mut)]
    pub creator: UncheckedAccount<'info>,
}

#[derive(Accounts)]
pub struct Check<'info> {
    pub apostille: Program<'info, apostille::program::Apostille>,
    /// CHECK: checked by apostille::verify
    pub config: UncheckedAccount<'info>,
    /// CHECK: checked by apostille::verify
    pub notary: UncheckedAccount<'info>,
    /// CHECK: checked by apostille::verify
    pub batch_log: UncheckedAccount<'info>,
    /// CHECK: checked by apostille::verify
    pub epoch: Option<UncheckedAccount<'info>>,
}
