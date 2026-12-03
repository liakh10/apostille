//! Open CPI example: a question resolver that reads a sealed answer.
//!
//! A creator fixes a question in advance: the exact canonical request (so its `request_commit` with a published salt is known; the
//! gateway accepts a caller-chosen salt in `Apostille-Salt`), the model that must answer, the least grade and witness cosigns, the
//! slot from which answers count (`open_slot`), the two answer markers (for example `YES` and `NO`), and a challenge window.
//!
//! Anyone runs the fixed request through Apostille after `open_slot`, stages the canonical response here, and submits the receipt.
//! The program CPIs `apostille::verify`, checks the return data came from Apostille, checks the request commit is the question's, the
//! policy, and that the staged response matches `response_commit`; the answer is the marker found in it (exactly one of the two).
//! The rule that makes the result deterministic: **the earliest sealed answer wins** (smallest `after_slot`, then smallest leaf). Any
//! earlier one submitted inside the challenge window replaces the current one. After the window, `finalize` asks Apostille for the
//! notary's status (`notary_status`, the second read-only instruction of the stable interface): a fault proven in the meantime at or
//! before the answer's batch voids the receipt, the answer is dropped and the question reopens; otherwise the answer is frozen, and
//! other programs read `Question.answer` and `Question.final_`.
//!
//! What this proves: the named model, through a provider's API, answered this exact request this way, first after `open_slot`. It
//! does not prove which weights ran, nor that the answer is true: the consumer chooses the model and the question.

use anchor_lang::prelude::*;
use anchor_lang::solana_program::program::get_return_data;
use apostille::state::{EpochProof, NotaryStatus, VerifyResult, NOTARY_STATUS_VERSION, VERIFY_RESULT_VERSION};

declare_id!("6QiJVHFmW7pUwc7Bqv4h8Fe9ZYTCGXcnHmxH1WgtLCfN");

pub const TAG_RESP: &[u8] = b"APOSTILLE-RESP-1";
pub const RESPONSE_MAX: usize = 2048;
pub const MARKER_MAX: usize = 32;
/// Lengths of the stable interface structs (program/test/vectors.json `interface`).
pub const VERIFY_RESULT_LEN: usize = 401;
pub const NOTARY_STATUS_LEN: usize = 79;

pub const ANSWER_NONE: u8 = 0;
pub const ANSWER_A: u8 = 1;
pub const ANSWER_B: u8 = 2;

#[error_code]
pub enum ResolverError {
    #[msg("no return data from the Apostille program")]
    NoReturn,
    #[msg("the sealed answer does not meet the question's policy")]
    Policy,
    #[msg("the receipt is for another request")]
    Request,
    #[msg("the answer was sealed before the question opened")]
    TooEarly,
    #[msg("the staged response does not match the receipt's response_commit")]
    Commit,
    #[msg("the response holds neither marker or both")]
    Ambiguous,
    #[msg("an answer sealed at the same time or earlier is already recorded")]
    NotEarlier,
    #[msg("the challenge window is over")]
    Closed,
    #[msg("the challenge window is still open")]
    StillOpen,
    #[msg("the staged response is longer than the buffer")]
    TooLong,
    #[msg("markers must be 1 to 32 bytes and differ")]
    Markers,
    #[msg("the notary account is not the recorded answer's notary")]
    WrongNotary,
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
    let (program, data) = get_return_data().ok_or(ResolverError::NoReturn)?;
    require_keys_eq!(program, apostille::ID, ResolverError::NoReturn);
    // the stable external interface (CONTRACT §3): check the version first; a later version only appends fields, so read the prefix
    require!(data.len() >= VERIFY_RESULT_LEN && data[0] == VERIFY_RESULT_VERSION, ResolverError::NoReturn);
    VerifyResult::deserialize(&mut &data[..]).map_err(|_| error!(ResolverError::NoReturn))
}

/// CPI the read-only `apostille::notary_status` and read NotaryStatus version 1 from the return data (program id checked). This is
/// how another program asks "is this notary faulted, and from which batch": never by reading the Notary account's offsets.
fn notary_status_cpi<'info>(apostille: &AccountInfo<'info>, notary: &AccountInfo<'info>) -> Result<NotaryStatus> {
    apostille::cpi::notary_status(CpiContext::new(apostille.key(), apostille::cpi::accounts::NotaryView { notary: notary.clone() }))?;
    let (program, data) = get_return_data().ok_or(ResolverError::NoReturn)?;
    require_keys_eq!(program, apostille::ID, ResolverError::NoReturn);
    require!(data.len() >= NOTARY_STATUS_LEN && data[0] == NOTARY_STATUS_VERSION, ResolverError::NoReturn);
    NotaryStatus::deserialize(&mut &data[..]).map_err(|_| error!(ResolverError::NoReturn))
}

pub fn contains(hay: &[u8], needle: &[u8]) -> bool {
    !needle.is_empty() && hay.len() >= needle.len() && hay.windows(needle.len()).any(|w| w == needle)
}

/// The answer a response gives: exactly one marker present. Markers are matched as whole JSON-string words: surrounded by
/// non-alphanumeric bytes, so "NO" does not match inside "NOTE".
pub fn answer_of(response: &[u8], a: &[u8], b: &[u8]) -> u8 {
    let word = |m: &[u8]| {
        response.windows(m.len()).enumerate().any(|(i, w)| {
            w == m && (i == 0 || !response[i - 1].is_ascii_alphanumeric()) && response.get(i + m.len()).map_or(true, |c| !c.is_ascii_alphanumeric())
        })
    };
    match (word(a), word(b)) {
        (true, false) => ANSWER_A,
        (false, true) => ANSWER_B,
        _ => ANSWER_NONE,
    }
}

#[program]
pub mod resolver {
    use super::*;

    #[allow(clippy::too_many_arguments)]
    pub fn create_question(
        ctx: Context<CreateQuestion>,
        id: u64,
        request_commit: [u8; 32],
        model_hash: [u8; 32],
        min_grade: u8,
        min_witnesses: u8,
        open_slot: u64,
        challenge_slots: u64,
        marker_a: String,
        marker_b: String,
    ) -> Result<()> {
        require!(!marker_a.is_empty() && marker_a.len() <= MARKER_MAX && !marker_b.is_empty() && marker_b.len() <= MARKER_MAX && marker_a != marker_b, ResolverError::Markers);
        let q = &mut ctx.accounts.question;
        q.creator = ctx.accounts.creator.key();
        q.id = id;
        q.request_commit = request_commit;
        q.model_hash = model_hash;
        q.min_grade = min_grade;
        q.min_witnesses = min_witnesses;
        q.open_slot = open_slot;
        q.challenge_slots = challenge_slots;
        q.marker_a = marker_a;
        q.marker_b = marker_b;
        q.answer = ANSWER_NONE;
        q.first_submit_slot = 0;
        q.final_ = false;
        q.bump = ctx.bumps.question;
        Ok(())
    }

    /// A submitter's staging buffer for one question.
    pub fn open_reveal(ctx: Context<OpenReveal>) -> Result<()> {
        let r = &mut ctx.accounts.reveal;
        r.question = ctx.accounts.question.key();
        r.submitter = ctx.accounts.submitter.key();
        r.response = vec![];
        r.bump = ctx.bumps.reveal;
        Ok(())
    }

    pub fn stage(ctx: Context<Stage>, offset: u32, bytes: Vec<u8>) -> Result<()> {
        let r = &mut ctx.accounts.reveal;
        let end = (offset as usize).checked_add(bytes.len()).ok_or(ResolverError::TooLong)?;
        require!(end <= RESPONSE_MAX, ResolverError::TooLong);
        if offset == 0 {
            r.response.clear(); // a write at 0 starts the response over
        }
        if r.response.len() < end {
            r.response.resize(end, 0);
        }
        r.response[offset as usize..end].copy_from_slice(&bytes);
        Ok(())
    }

    /// Submit a sealed answer. Records it when it is the first, or earlier than the recorded one, inside the challenge window.
    pub fn submit<'info>(ctx: Context<'info, Submit<'info>>, salt: [u8; 32], receipt: Vec<u8>, proof: Vec<[u8; 32]>, epoch_proof: Option<EpochProof>) -> Result<()> {
        let now = Clock::get()?.slot;
        let a = &ctx.accounts;
        let q = &a.question;
        require!(!q.final_, ResolverError::Closed);
        require!(q.first_submit_slot == 0 || now <= q.first_submit_slot.saturating_add(q.challenge_slots), ResolverError::Closed);
        let r = verify_cpi(&a.apostille.to_account_info(), &a.config, &a.notary, &a.batch_log, a.epoch.as_ref().map(|e| e.to_account_info()), ctx.remaining_accounts, receipt, proof, epoch_proof)?;
        require!(r.request_commit == q.request_commit, ResolverError::Request);
        require!(r.model_reported_hash == q.model_hash && r.grade >= q.min_grade && r.witnesses >= q.min_witnesses && !r.notary_faulted, ResolverError::Policy);
        require!(r.after_slot >= q.open_slot, ResolverError::TooEarly);
        let resp = &a.reveal.response;
        let commit = solana_sha256_hasher::hashv(&[TAG_RESP, &salt, resp]).to_bytes();
        require!(commit == r.response_commit, ResolverError::Commit);
        let answer = answer_of(resp, q.marker_a.as_bytes(), q.marker_b.as_bytes());
        require!(answer != ANSWER_NONE, ResolverError::Ambiguous);
        if q.answer != ANSWER_NONE {
            require!((r.after_slot, r.leaf) < (q.after_slot, q.leaf), ResolverError::NotEarlier);
        }
        let qm = &mut ctx.accounts.question;
        if qm.first_submit_slot == 0 {
            qm.first_submit_slot = now;
        }
        qm.answer = answer;
        qm.after_slot = r.after_slot;
        qm.leaf = r.leaf;
        qm.batch_seq = r.batch_seq;
        qm.notary = r.notary;
        emit!(Answered { question: qm.key(), answer, after_slot: r.after_slot, leaf: r.leaf, batch_seq: r.batch_seq, grade: r.grade, witnesses: r.witnesses });
        Ok(())
    }

    /// Permissionless, after the challenge window: freeze the answer. The window is time for a fault to be proven, so the notary is
    /// asked again through `notary_status`: if it was faulted at or before the answer's batch (`batch_seq >= fault_seq`), the receipt
    /// is void, the recorded answer is dropped and the question reopens for a new first answer.
    pub fn finalize(ctx: Context<Finalize>) -> Result<()> {
        let a = &ctx.accounts;
        require!(!a.question.final_, ResolverError::Closed);
        require!(a.question.answer != ANSWER_NONE, ResolverError::StillOpen);
        require!(Clock::get()?.slot > a.question.first_submit_slot.saturating_add(a.question.challenge_slots), ResolverError::StillOpen);
        let s = notary_status_cpi(&a.apostille.to_account_info(), &a.notary)?;
        require_keys_eq!(s.notary, a.question.notary, ResolverError::WrongNotary);
        let q = &mut ctx.accounts.question;
        if s.faulted && q.batch_seq >= s.fault_seq {
            emit!(Voided { question: q.key(), leaf: q.leaf, batch_seq: q.batch_seq, fault_seq: s.fault_seq });
            q.answer = ANSWER_NONE;
            q.after_slot = 0;
            q.leaf = [0; 32];
            q.batch_seq = 0;
            q.notary = Pubkey::default();
            q.first_submit_slot = 0;
            return Ok(());
        }
        q.final_ = true;
        emit!(Finalized { question: q.key(), answer: q.answer, leaf: q.leaf });
        Ok(())
    }

    /// The submitter takes the buffer's rent back.
    pub fn close_reveal(_ctx: Context<CloseReveal>) -> Result<()> {
        Ok(())
    }
}

#[account]
#[derive(InitSpace)]
pub struct Question {
    pub creator: Pubkey,
    pub id: u64,
    pub request_commit: [u8; 32],
    pub model_hash: [u8; 32],
    pub min_grade: u8,
    pub min_witnesses: u8,
    pub open_slot: u64,
    pub challenge_slots: u64,
    #[max_len(32)]
    pub marker_a: String,
    #[max_len(32)]
    pub marker_b: String,
    /// 0 none yet, 1 marker_a, 2 marker_b
    pub answer: u8,
    pub after_slot: u64,
    pub leaf: [u8; 32],
    pub batch_seq: u64,
    pub notary: Pubkey,
    pub first_submit_slot: u64,
    pub final_: bool,
    pub bump: u8,
}

#[account]
#[derive(InitSpace)]
pub struct Reveal {
    pub question: Pubkey,
    pub submitter: Pubkey,
    #[max_len(2048)]
    pub response: Vec<u8>,
    pub bump: u8,
}

#[event]
pub struct Answered {
    pub question: Pubkey,
    pub answer: u8,
    pub after_slot: u64,
    pub leaf: [u8; 32],
    pub batch_seq: u64,
    pub grade: u8,
    pub witnesses: u8,
}

#[event]
pub struct Finalized {
    pub question: Pubkey,
    pub answer: u8,
    pub leaf: [u8; 32],
}

#[event]
pub struct Voided {
    pub question: Pubkey,
    pub leaf: [u8; 32],
    pub batch_seq: u64,
    pub fault_seq: u64,
}

#[derive(Accounts)]
#[instruction(id: u64)]
pub struct CreateQuestion<'info> {
    #[account(mut)]
    pub creator: Signer<'info>,
    #[account(init, payer = creator, space = 8 + Question::INIT_SPACE, seeds = [b"question", creator.key().as_ref(), &id.to_le_bytes()], bump)]
    pub question: Account<'info, Question>,
    pub system_program: Program<'info, System>,
}

#[derive(Accounts)]
pub struct OpenReveal<'info> {
    #[account(mut)]
    pub submitter: Signer<'info>,
    pub question: Account<'info, Question>,
    #[account(init, payer = submitter, space = 8 + Reveal::INIT_SPACE, seeds = [b"reveal", question.key().as_ref(), submitter.key().as_ref()], bump)]
    pub reveal: Account<'info, Reveal>,
    pub system_program: Program<'info, System>,
}

#[derive(Accounts)]
pub struct Stage<'info> {
    pub submitter: Signer<'info>,
    #[account(mut, has_one = submitter)]
    pub reveal: Account<'info, Reveal>,
}

#[derive(Accounts)]
pub struct Submit<'info> {
    pub submitter: Signer<'info>,
    #[account(mut)]
    pub question: Account<'info, Question>,
    #[account(has_one = submitter, has_one = question)]
    pub reveal: Account<'info, Reveal>,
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
pub struct Finalize<'info> {
    #[account(mut)]
    pub question: Account<'info, Question>,
    pub apostille: Program<'info, apostille::program::Apostille>,
    /// CHECK: the Notary PDA of the recorded answer's notary (checked by apostille::notary_status; its key is compared in the handler)
    pub notary: UncheckedAccount<'info>,
}

#[derive(Accounts)]
pub struct CloseReveal<'info> {
    #[account(mut)]
    pub submitter: Signer<'info>,
    #[account(mut, close = submitter, has_one = submitter)]
    pub reveal: Account<'info, Reveal>,
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn markers_are_whole_words() {
        assert_eq!(answer_of(br#"{"text":"YES."}"#, b"YES", b"NO"), ANSWER_A);
        assert_eq!(answer_of(br#"{"text":"NO"}"#, b"YES", b"NO"), ANSWER_B);
        assert_eq!(answer_of(br#"{"text":"NOTE: YESTERDAY"}"#, b"YES", b"NO"), ANSWER_NONE);
        assert_eq!(answer_of(br#"{"text":"YES or NO"}"#, b"YES", b"NO"), ANSWER_NONE);
        assert_eq!(answer_of(b"", b"YES", b"NO"), ANSWER_NONE);
    }

    #[test]
    fn contains_works() {
        assert!(contains(b"abc APPROVE 1 x 5 def", b"APPROVE 1 x 5"));
        assert!(!contains(b"APPROVE 1 x 50", b"APPROVE 1 x 5 "));
        assert!(!contains(b"", b"x"));
    }
}
