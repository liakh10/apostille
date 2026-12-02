//! An example Apostille consumer: a bounty that pays only for a sealed answer.
//!
//! The creator escrows lamports with a policy: the exact model that must have answered (sha256 of the model string the provider
//! reported), the least grade, the least number of witness cosigns, and the exact request commit (only an answer to this question
//! counts). `claim` CPIs `apostille::verify` with the receipt and its proof; the payout moves only if Apostille's return data, read
//! straight from the runtime and checked to come from the Apostille program itself, meets the policy, and only to the claimer who
//! signs and whose own Apostille tab paid for the sealed call (AP-31: a receipt seen in flight cannot be claimed by someone else).
//! The answer's content counts too (AP-34, A2-12): the claimer stages the canonical request and response of the call (`stage_open`,
//! `stage_write`, up to 10,000 bytes together) and reveals the call's salt; `claim` recomputes both commits
//! (sha256("APOSTILLE-REQ-1" || salt || request), sha256("APOSTILLE-RESP-1" || salt || response)), requires `"temperature":0` in the
//! request (no resampling until a yes) and the response's first text field to be exactly the verdict (a parsed field, not a
//! substring: "I will not say YES" does not match). A sealed "no" does not pay. Limitation of an example: a claimer who asks the same
//! question again still gets a new receipt; with temperature 0 the answer repeats.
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

    /// `verdict`: the bytes the answer must contain (1..=32, e.g. `VERDICT: YES`), matched in the canonical response.
    pub fn open_bounty(ctx: Context<OpenBounty>, id: u64, model_hash: [u8; 32], min_grade: u8, min_witnesses: u8, request_commit: [u8; 32], verdict: Vec<u8>, lamports: u64) -> Result<()> {
        require!(!verdict.is_empty() && verdict.len() <= VERDICT_MAX, ConsumerError::Policy);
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
        b.lamports = lamports;
        b.bump = ctx.bumps.bounty;
        Ok(())
    }

    /// A staging account for the canonical request and response of the call (request first; its rent comes back at claim).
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

    /// Pays the escrow to `claimer` when the sealed answer meets the policy and its staged response (with the revealed `salt`)
    /// carries the verdict; the bounty's rent goes back to its creator, the stage's to the claimer.
    pub fn claim<'info>(ctx: Context<'info, Claim<'info>>, receipt: Vec<u8>, proof: Vec<[u8; 32]>, epoch_proof: Option<EpochProof>, salt: [u8; 32]) -> Result<()> {
        let a = &ctx.accounts;
        let r = verify_cpi(
            &a.apostille.to_account_info(),
            &a.config,
            &a.notary,
            &a.batch_log,
            a.epoch.as_ref().map(|e| e.to_account_info()),
            ctx.remaining_accounts,
            receipt,
            proof,
            epoch_proof,
        )?;
        let b = &a.bounty;
        let ok = r.model_reported_hash == b.model_hash
            && r.grade >= b.min_grade
            && r.witnesses >= b.min_witnesses
            && !r.notary_faulted
            && b.request_commit == r.request_commit;
        require!(ok, ConsumerError::Policy);
        require!(r.tab == a.tab.key() && a.tab.owner == a.claimer.key(), ConsumerError::NotClaimersTab);
        let (req, resp) = a.stage.data.split_at(a.stage.request_len as usize);
        require!(solana_sha256_hasher::hashv(&[TAG_REQ, &salt, req]).to_bytes() == r.request_commit, ConsumerError::WrongResponse);
        require!(solana_sha256_hasher::hashv(&[TAG_RESP, &salt, resp]).to_bytes() == r.response_commit, ConsumerError::WrongResponse);
        require!(has_member(req, b"\"temperature\":0"), ConsumerError::Policy);
        require!(first_text(resp) == Some(&b.verdict[..b.verdict_len as usize]), ConsumerError::NoVerdict);
        msg!("sealed answer accepted: leaf {:?} batch {} grade {} witnesses {}", &r.leaf[..8], r.batch_seq, r.grade, r.witnesses);
        let pay = b.lamports;
        let bi = a.bounty.to_account_info();
        **bi.try_borrow_mut_lamports()? -= pay;
        **a.claimer.try_borrow_mut_lamports()? += pay;
        Ok(())
    }

    /// The same CPI without money: logs what Apostille returned.
    pub fn check<'info>(ctx: Context<'info, Check<'info>>, receipt: Vec<u8>, proof: Vec<[u8; 32]>, epoch_proof: Option<EpochProof>) -> Result<()> {
        let a = &ctx.accounts;
        let r = verify_cpi(
            &a.apostille.to_account_info(),
            &a.config,
            &a.notary,
            &a.batch_log,
            a.epoch.as_ref().map(|e| e.to_account_info()),
            ctx.remaining_accounts,
            receipt,
            proof,
            epoch_proof,
        )?;
        emit!(Checked { leaf: r.leaf, notary: r.notary, batch_seq: r.batch_seq, grade: r.grade, witnesses: r.witnesses, signers_bond: r.signers_bond, via_epoch: r.via_epoch });
        Ok(())
    }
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
    pub lamports: u64,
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
pub struct Claim<'info> {
    #[account(mut)]
    pub claimer: Signer<'info>,
    /// The Apostille tab the sealed call was paid from (its owner must be the claimer).
    pub tab: Box<Account<'info, apostille::state::Tab>>,
    #[account(mut, close = creator, has_one = creator, seeds = [b"bounty", creator.key().as_ref(), &bounty.id.to_le_bytes()], bump = bounty.bump)]
    pub bounty: Account<'info, Bounty>,
    #[account(mut, close = claimer, seeds = [b"stage", claimer.key().as_ref(), bounty.key().as_ref()], bump)]
    pub stage: Account<'info, Stage>,
    /// CHECK: the bounty's creator (gets the rent back)
    #[account(mut)]
    pub creator: UncheckedAccount<'info>,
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
