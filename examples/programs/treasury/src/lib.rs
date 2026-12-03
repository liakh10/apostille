//! Open CPI example: an agent treasury that spends only on a sealed decision.
//!
//! An operator (the agent's key) keeps SOL in a treasury PDA with a policy: the exact model that must decide (sha256 of the model
//! string the provider reported), the least grade, the least witness cosigns, and a cap per spend. To spend, the operator files a
//! proposal (recipient, amount); the proposal names the exact decision line the model must write:
//!
//! `APPROVE <spend_id> <recipient base58> <lamports>`
//!
//! The operator asks the model through Apostille, stages the canonical response (CONTRACT §4) in the proposal, and anyone may then
//! execute: the program CPIs `apostille::verify`, checks the return data came from the Apostille program, checks the policy, checks the
//! decision was sealed after the proposal was filed, recomputes `response_commit = sha256("APOSTILLE-RESP-1" ‖ salt ‖ response)` from the
//! staged bytes, and finds the decision line in them. Only then do lamports move, once per proposal.
//!
//! What this proves and what it does not: the named model, through a provider's API, wrote the approval for this exact spend after it
//! was proposed, to the exact request fixed in the proposal (`request_commit`, required). It does not prove which weights ran; the
//! operator wrote the request, so publish it (canonical request + salt) with the proposal for anyone to read.

use anchor_lang::prelude::*;
use anchor_lang::solana_program::program::get_return_data;
use apostille::state::{EpochProof, VerifyResult, VERIFY_RESULT_VERSION};

declare_id!("D88NkEpXCKaVCVQE8CwYdA7ozjbEQs5mwcJoGtvL6Wgy");

pub const TAG_RESP: &[u8] = b"APOSTILLE-RESP-1";
pub const RESPONSE_MAX: usize = 2048;
/// VerifyResult version 2 is 401 bytes (program/test/vectors.json `interface`).
pub const VERIFY_RESULT_LEN: usize = 401;

#[error_code]
pub enum TreasuryError {
    #[msg("no return data from the Apostille program")]
    NoReturn,
    #[msg("the sealed answer does not meet the treasury's policy")]
    Policy,
    #[msg("the decision was sealed before the proposal was filed")]
    Stale,
    #[msg("the staged response does not match the receipt's response_commit")]
    Commit,
    #[msg("the response does not contain the approval line for this spend")]
    NotApproved,
    #[msg("the request is not the one this proposal fixed")]
    Request,
    #[msg("the amount is above the treasury's cap per spend")]
    Cap,
    #[msg("the proposal is already executed")]
    Done,
    #[msg("the staged response is longer than the buffer")]
    TooLong,
    #[msg("the recipient account is not the proposal's")]
    Recipient,
}

/// CPI `apostille::verify` and read its return data, insisting it came from the Apostille program.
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
    let (program, data) = get_return_data().ok_or(TreasuryError::NoReturn)?;
    require_keys_eq!(program, apostille::ID, TreasuryError::NoReturn);
    // the stable external interface (CONTRACT §3): check the version first; a later version only appends fields, so read the prefix
    require!(data.len() >= VERIFY_RESULT_LEN && data[0] == VERIFY_RESULT_VERSION, TreasuryError::NoReturn);
    VerifyResult::deserialize(&mut &data[..]).map_err(|_| error!(TreasuryError::NoReturn))
}

/// The needle appears as a whole phrase: not glued to letters or digits on either side ("APPROVE 1 x 5" is not inside "… 50").
pub fn contains_phrase(hay: &[u8], needle: &[u8]) -> bool {
    !needle.is_empty()
        && hay.len() >= needle.len()
        && hay.windows(needle.len()).enumerate().any(|(i, w)| {
            w == needle && (i == 0 || !hay[i - 1].is_ascii_alphanumeric()) && hay.get(i + needle.len()).map_or(true, |c| !c.is_ascii_alphanumeric())
        })
}

pub fn decision_line(spend_id: u64, recipient: &Pubkey, lamports: u64) -> String {
    format!("APPROVE {} {} {}", spend_id, recipient, lamports)
}

#[program]
pub mod treasury {
    use super::*;

    pub fn init_treasury(ctx: Context<InitTreasury>, id: u64, model_hash: [u8; 32], min_grade: u8, min_witnesses: u8, max_spend: u64) -> Result<()> {
        let t = &mut ctx.accounts.treasury;
        t.operator = ctx.accounts.operator.key();
        t.id = id;
        t.model_hash = model_hash;
        t.min_grade = min_grade;
        t.min_witnesses = min_witnesses;
        t.max_spend = max_spend;
        t.spent = 0;
        t.bump = ctx.bumps.treasury;
        Ok(())
    }

    /// Anyone can fund the treasury.
    pub fn deposit(ctx: Context<Deposit>, lamports: u64) -> Result<()> {
        anchor_lang::system_program::transfer(
            CpiContext::new(ctx.accounts.system_program.key(), anchor_lang::system_program::Transfer { from: ctx.accounts.from.to_account_info(), to: ctx.accounts.treasury.to_account_info() }),
            lamports,
        )
    }

    /// The operator files a spend; the slot it lands in is the earliest a decision may be sealed.
    /// `request_commit` is required (audit AP-33): the exact question is fixed and public before the model answers, so anyone can
    /// check the prompt did not dictate the approval (publish the canonical request and its salt next to the proposal).
    pub fn propose(ctx: Context<Propose>, spend_id: u64, recipient: Pubkey, lamports: u64, request_commit: [u8; 32]) -> Result<()> {
        require!(lamports <= ctx.accounts.treasury.max_spend, TreasuryError::Cap);
        let p = &mut ctx.accounts.proposal;
        p.treasury = ctx.accounts.treasury.key();
        p.spend_id = spend_id;
        p.recipient = recipient;
        p.lamports = lamports;
        p.request_commit = request_commit;
        p.filed_slot = Clock::get()?.slot;
        p.executed = false;
        p.response = vec![];
        p.bump = ctx.bumps.proposal;
        emit!(Proposed { treasury: p.treasury, spend_id, recipient, lamports, decision: decision_line(spend_id, &recipient, lamports) });
        Ok(())
    }

    /// Stage the canonical response bytes (in pieces when they do not fit one transaction); a write at offset 0 starts over.
    pub fn stage(ctx: Context<Stage>, offset: u32, bytes: Vec<u8>) -> Result<()> {
        let p = &mut ctx.accounts.proposal;
        require!(!p.executed, TreasuryError::Done);
        let end = (offset as usize).checked_add(bytes.len()).ok_or(TreasuryError::TooLong)?;
        require!(end <= RESPONSE_MAX, TreasuryError::TooLong);
        if offset == 0 {
            p.response.clear(); // a write at 0 starts the response over
        }
        if p.response.len() < end {
            p.response.resize(end, 0);
        }
        p.response[offset as usize..end].copy_from_slice(&bytes);
        Ok(())
    }

    /// Permissionless: pays the proposal when the sealed decision verifies and approves exactly this spend.
    pub fn execute<'info>(ctx: Context<'info, Execute<'info>>, salt: [u8; 32], receipt: Vec<u8>, proof: Vec<[u8; 32]>, epoch_proof: Option<EpochProof>) -> Result<()> {
        let a = &ctx.accounts;
        require!(!a.proposal.executed, TreasuryError::Done);
        require_keys_eq!(a.recipient.key(), a.proposal.recipient, TreasuryError::Recipient);
        let r = verify_cpi(&a.apostille.to_account_info(), &a.config, &a.notary, &a.batch_log, a.epoch.as_ref().map(|e| e.to_account_info()), ctx.remaining_accounts, receipt, proof, epoch_proof)?;
        let t = &a.treasury;
        let p = &a.proposal;
        require!(r.model_reported_hash == t.model_hash && r.grade >= t.min_grade && r.witnesses >= t.min_witnesses && !r.notary_faulted, TreasuryError::Policy);
        require!(r.after_slot > p.filed_slot, TreasuryError::Stale);
        require!(p.request_commit == r.request_commit, TreasuryError::Request);
        let commit = solana_sha256_hasher::hashv(&[TAG_RESP, &salt, &p.response]).to_bytes();
        require!(commit == r.response_commit, TreasuryError::Commit);
        require!(contains_phrase(&p.response, decision_line(p.spend_id, &p.recipient, p.lamports).as_bytes()), TreasuryError::NotApproved);

        let lamports = p.lamports;
        let ti = a.treasury.to_account_info();
        let rent_floor = Rent::get()?.minimum_balance(ti.data_len());
        require!(ti.lamports().saturating_sub(lamports) >= rent_floor, TreasuryError::Cap);
        **ti.try_borrow_mut_lamports()? -= lamports;
        **a.recipient.try_borrow_mut_lamports()? += lamports;
        let leaf = r.leaf;
        let pm = &mut ctx.accounts.proposal;
        pm.executed = true;
        pm.leaf = leaf;
        ctx.accounts.treasury.spent = ctx.accounts.treasury.spent.saturating_add(lamports);
        emit!(Executed { treasury: ctx.accounts.treasury.key(), spend_id: pm.spend_id, recipient: pm.recipient, lamports, leaf, batch_seq: r.batch_seq, grade: r.grade, witnesses: r.witnesses });
        Ok(())
    }

    /// The operator withdraws an unexecuted proposal (its rent comes back).
    pub fn cancel(_ctx: Context<Cancel>) -> Result<()> {
        Ok(())
    }
}

#[account]
#[derive(InitSpace)]
pub struct Treasury {
    pub operator: Pubkey,
    pub id: u64,
    pub model_hash: [u8; 32],
    pub min_grade: u8,
    pub min_witnesses: u8,
    pub max_spend: u64,
    pub spent: u64,
    pub bump: u8,
}

#[account]
#[derive(InitSpace)]
pub struct Proposal {
    pub treasury: Pubkey,
    pub spend_id: u64,
    pub recipient: Pubkey,
    pub lamports: u64,
    pub request_commit: [u8; 32],
    pub filed_slot: u64,
    pub executed: bool,
    pub leaf: [u8; 32],
    #[max_len(2048)]
    pub response: Vec<u8>,
    pub bump: u8,
}

#[event]
pub struct Proposed {
    pub treasury: Pubkey,
    pub spend_id: u64,
    pub recipient: Pubkey,
    pub lamports: u64,
    pub decision: String,
}

#[event]
pub struct Executed {
    pub treasury: Pubkey,
    pub spend_id: u64,
    pub recipient: Pubkey,
    pub lamports: u64,
    pub leaf: [u8; 32],
    pub batch_seq: u64,
    pub grade: u8,
    pub witnesses: u8,
}

#[derive(Accounts)]
#[instruction(id: u64)]
pub struct InitTreasury<'info> {
    #[account(mut)]
    pub operator: Signer<'info>,
    #[account(init, payer = operator, space = 8 + Treasury::INIT_SPACE, seeds = [b"treasury", operator.key().as_ref(), &id.to_le_bytes()], bump)]
    pub treasury: Account<'info, Treasury>,
    pub system_program: Program<'info, System>,
}

#[derive(Accounts)]
pub struct Deposit<'info> {
    #[account(mut)]
    pub from: Signer<'info>,
    #[account(mut)]
    pub treasury: Account<'info, Treasury>,
    pub system_program: Program<'info, System>,
}

#[derive(Accounts)]
#[instruction(spend_id: u64)]
pub struct Propose<'info> {
    #[account(mut)]
    pub operator: Signer<'info>,
    #[account(has_one = operator)]
    pub treasury: Account<'info, Treasury>,
    #[account(init, payer = operator, space = 8 + Proposal::INIT_SPACE, seeds = [b"proposal", treasury.key().as_ref(), &spend_id.to_le_bytes()], bump)]
    pub proposal: Account<'info, Proposal>,
    pub system_program: Program<'info, System>,
}

#[derive(Accounts)]
pub struct Stage<'info> {
    pub operator: Signer<'info>,
    #[account(has_one = operator)]
    pub treasury: Account<'info, Treasury>,
    #[account(mut, has_one = treasury)]
    pub proposal: Account<'info, Proposal>,
}

#[derive(Accounts)]
pub struct Execute<'info> {
    #[account(mut)]
    pub treasury: Account<'info, Treasury>,
    #[account(mut, has_one = treasury, seeds = [b"proposal", treasury.key().as_ref(), &proposal.spend_id.to_le_bytes()], bump = proposal.bump)]
    pub proposal: Account<'info, Proposal>,
    /// CHECK: must equal proposal.recipient (checked in the handler)
    #[account(mut)]
    pub recipient: UncheckedAccount<'info>,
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
pub struct Cancel<'info> {
    #[account(mut)]
    pub operator: Signer<'info>,
    #[account(has_one = operator)]
    pub treasury: Account<'info, Treasury>,
    #[account(mut, close = operator, has_one = treasury, constraint = !proposal.executed @ TreasuryError::Done)]
    pub proposal: Account<'info, Proposal>,
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn decision_line_is_a_whole_phrase() {
        let r = Pubkey::new_from_array([7; 32]);
        let line = decision_line(3, &r, 5);
        assert!(contains_phrase(format!(r#"{{"text":"{line}"}}"#).as_bytes(), line.as_bytes()));
        assert!(contains_phrase(format!("{line}.").as_bytes(), line.as_bytes()));
        assert!(!contains_phrase(format!("{line}0").as_bytes(), line.as_bytes()), "5 inside 50");
        assert!(!contains_phrase(format!("X{line}").as_bytes(), line.as_bytes()));
        assert!(!contains_phrase(decision_line(3, &r, 50).as_bytes(), line.as_bytes()));
        assert!(!contains_phrase(decision_line(31, &r, 5).as_bytes(), line.as_bytes()));
        assert!(!contains_phrase(b"", line.as_bytes()));
    }
}
