//! An example Apostille consumer: a bounty that pays only for a sealed answer.
//!
//! The creator escrows lamports with a policy: the exact model that must have answered (sha256 of the model string the provider
//! reported), the least grade, the least number of witness cosigns, and the exact request commit (only an answer to this question
//! counts). `claim` CPIs `apostille::verify` with the receipt and its proof; the payout moves only if Apostille's return data, read
//! straight from the runtime and checked to come from the Apostille program itself, meets the policy, and only to the claimer who
//! signs and whose own Apostille tab paid for the sealed call (AP-31: a receipt seen in flight cannot be claimed by someone else).
//! `check` runs the same CPI without money and logs what came back (the lab uses it).
//!
//! Copy this pattern: never trust return data without checking its program id (Anchor's `Return::get` does not), and pass the
//! Apostille program as the program you CPI (Anchor's CPI helper pins its id).

use anchor_lang::prelude::*;
use anchor_lang::solana_program::program::get_return_data;
use apostille::state::{EpochProof, VerifyResult};

declare_id!("HEP4psQTmkaLoG4DRwcnFAGHET5y4Teeni21u2FoWxYz");

#[error_code]
pub enum ConsumerError {
    #[msg("no return data from the Apostille program")]
    NoReturn,
    #[msg("the receipt does not meet this bounty's policy")]
    Policy,
    #[msg("the sealed call was not paid from the claimer's own tab")]
    NotClaimersTab,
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

    pub fn open_bounty(ctx: Context<OpenBounty>, id: u64, model_hash: [u8; 32], min_grade: u8, min_witnesses: u8, request_commit: [u8; 32], lamports: u64) -> Result<()> {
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
        b.lamports = lamports;
        b.bump = ctx.bumps.bounty;
        Ok(())
    }

    /// Pays the escrow to `claimer` when the sealed answer meets the policy; the bounty account's rent goes back to its creator.
    pub fn claim<'info>(ctx: Context<'info, Claim<'info>>, receipt: Vec<u8>, proof: Vec<[u8; 32]>, epoch_proof: Option<EpochProof>) -> Result<()> {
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
    pub lamports: u64,
    pub bump: u8,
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
pub struct Claim<'info> {
    #[account(mut)]
    pub claimer: Signer<'info>,
    /// The Apostille tab the sealed call was paid from (its owner must be the claimer).
    pub tab: Box<Account<'info, apostille::state::Tab>>,
    #[account(mut, close = creator, has_one = creator, seeds = [b"bounty", creator.key().as_ref(), &bounty.id.to_le_bytes()], bump = bounty.bump)]
    pub bounty: Account<'info, Bounty>,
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
