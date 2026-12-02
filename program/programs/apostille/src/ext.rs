//! What the program reads of other programs and of the runtime by hand: the upgradeable loader (its upgrade authority alone runs
//! `init_config`), SPL Token / Token-2022 mints and accounts (the holder exemption, no account scans), the Ed25519 precompile through the
//! instructions sysvar (the fault proofs), and lamport moves out of accounts this program owns.
//!
//! The Ed25519 check: the precompile verifies whatever its offsets name, possibly bytes of another instruction. So only the layout
//! `web3.Ed25519Program.createInstructionWithPublicKey` builds is accepted, exact to the byte: one signature, padding 0, every
//! instruction index 0xFFFF ("this instruction"), key at 16, signature at 48, message at 112 with exactly the expected length, and the
//! instruction ending right after the message. Then the key and message the runtime verified are the ones compared here.

use anchor_lang::prelude::*;
use solana_instructions_sysvar::{load_current_index_checked, load_instruction_at_checked};

use crate::errors::ApostilleError;

pub const TOKEN_ID: Pubkey = pubkey!("TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA");
pub const TOKEN_2022_ID: Pubkey = pubkey!("TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb");
pub const LOADER_ID: Pubkey = pubkey!("BPFLoaderUpgradeab1e11111111111111111111111");
pub const ED25519_ID: Pubkey = pubkey!("Ed25519SigVerify111111111111111111111111111");
pub const INSTRUCTIONS_ID: Pubkey = pubkey!("Sysvar1nstructions1111111111111111111111111");
pub const SLOT_HASHES_ID: Pubkey = pubkey!("SysvarS1otHashes111111111111111111111111111");

/// The hash of the oldest slot at or after `target` that the SlotHashes sysvar still holds (u64 count, then (u64 slot, [32] hash)
/// newest first), or None when `target` has not happened or already fell out.
pub fn slot_hash_from(sysvar: &AccountInfo, target: u64) -> Result<Option<[u8; 32]>> {
    require_keys_eq!(sysvar.key(), SLOT_HASHES_ID, ApostilleError::BadSlotHashes);
    let d = sysvar.try_borrow_data()?;
    require!(d.len() >= 8, ApostilleError::BadSlotHashes);
    let n = (u64::from_le_bytes(d[..8].try_into().unwrap()) as usize).min((d.len() - 8) / 40);
    let mut found = None;
    for i in 0..n {
        let at = 8 + 40 * i;
        let s = u64::from_le_bytes(d[at..at + 8].try_into().unwrap());
        if s < target {
            return Ok(found);
        }
        found = Some(d[at + 8..at + 40].try_into().unwrap());
        if s == target {
            return Ok(found);
        }
    }
    // every held slot is newer than target: the first slot at or after it already fell out
    Ok(None)
}

fn key_at(d: &[u8], at: usize) -> Pubkey {
    Pubkey::new_from_array(d[at..at + 32].try_into().unwrap())
}

/// The upgrade authority recorded in this program's ProgramData account (None when the program is frozen).
pub fn upgrade_authority(program_data: &AccountInfo, program: &Pubkey) -> Result<Option<Pubkey>> {
    let expect = Pubkey::find_program_address(&[program.as_ref()], &LOADER_ID).0;
    require_keys_eq!(program_data.key(), expect, ApostilleError::NotUpgradeAuthority);
    require_keys_eq!(*program_data.owner, LOADER_ID, ApostilleError::NotUpgradeAuthority);
    let d = program_data.try_borrow_data()?;
    require!(d.len() >= 45 && d[..4] == [3, 0, 0, 0], ApostilleError::NotUpgradeAuthority);
    Ok(if d[12] == 1 { Some(key_at(&d, 13)) } else { None })
}

pub fn is_token_program(key: &Pubkey) -> bool {
    *key == TOKEN_ID || *key == TOKEN_2022_ID
}

/// The decimals of an initialized mint of SPL Token or Token-2022.
pub fn mint_decimals(m: &AccountInfo) -> Option<u8> {
    if !is_token_program(m.owner) {
        return None;
    }
    let d = m.try_borrow_data().ok()?;
    let shape = d.len() == 82 || (*m.owner == TOKEN_2022_ID && d.len() > 165 && d[165] == 1);
    (shape && d[45] == 1).then(|| d[44])
}

/// (mint, owner, amount) of an initialized token account of SPL Token or Token-2022.
pub fn token_view(account: &AccountInfo) -> Option<(Pubkey, Pubkey, u64)> {
    if !is_token_program(account.owner) {
        return None;
    }
    let d = account.try_borrow_data().ok()?;
    if d.len() < 165 || d[108] != 1 {
        return None;
    }
    if d.len() > 165 && (*account.owner != TOKEN_2022_ID || d[165] != 2) {
        return None;
    }
    Some((key_at(&d, 0), key_at(&d, 32), u64::from_le_bytes(d[64..72].try_into().unwrap())))
}

/// Lamports out of an account this program owns.
pub fn shift(from: &AccountInfo, to: &AccountInfo, lamports: u64) -> Result<()> {
    if lamports == 0 {
        return Ok(());
    }
    let left = from.lamports().checked_sub(lamports).ok_or(ApostilleError::Overflow)?;
    let now = to.lamports().checked_add(lamports).ok_or(ApostilleError::Overflow)?;
    **from.try_borrow_mut_lamports()? = left;
    **to.try_borrow_mut_lamports()? = now;
    Ok(())
}

/// Close an account this program owns: every lamport to `to`, then handed back to the system program, empty.
pub fn close<'info>(info: &AccountInfo<'info>, to: &AccountInfo<'info>) -> Result<()> {
    require_keys_neq!(info.key(), to.key(), ApostilleError::WrongRecipient);
    shift(info, to, info.lamports())?;
    info.assign(&anchor_lang::solana_program::system_program::ID);
    info.resize(0)?;
    Ok(())
}

/// Lamports above the rent-exempt minimum of an account.
pub fn above_rent(info: &AccountInfo) -> Result<u64> {
    let rent = Rent::get()?.minimum_balance(info.data_len());
    Ok(info.lamports().saturating_sub(rent))
}

const THIS_IX: u16 = u16::MAX;
const KEY_AT: usize = 16;
const SIG_AT: usize = 48;
const MSG_AT: usize = 112;

/// The Ed25519 instruction `back` places before the current one proves `signer` signed exactly `msg`.
pub fn signed(ix_sysvar: &AccountInfo, back: usize, signer: &Pubkey, msg: &[u8]) -> Result<()> {
    require_keys_eq!(ix_sysvar.key(), INSTRUCTIONS_ID, ApostilleError::NoSignature);
    let current = load_current_index_checked(ix_sysvar)? as usize;
    require!(current >= back && back > 0, ApostilleError::NoSignature);
    let ix = load_instruction_at_checked(current - back, ix_sysvar)?;
    require_keys_eq!(ix.program_id, ED25519_ID, ApostilleError::NoSignature);
    let d = &ix.data;
    require!(d.len() == MSG_AT + msg.len(), ApostilleError::BadSignatureLayout);
    require!(d[0] == 1 && d[1] == 0, ApostilleError::BadSignatureLayout);
    let word = |i: usize| u16::from_le_bytes([d[i], d[i + 1]]);
    require!(word(2) as usize == SIG_AT && word(4) == THIS_IX, ApostilleError::BadSignatureLayout);
    require!(word(6) as usize == KEY_AT && word(8) == THIS_IX, ApostilleError::BadSignatureLayout);
    require!(word(10) as usize == MSG_AT && word(12) as usize == msg.len() && word(14) == THIS_IX, ApostilleError::BadSignatureLayout);
    require!(&d[KEY_AT..KEY_AT + 32] == signer.as_ref(), ApostilleError::WrongSigner);
    require!(&d[MSG_AT..] == msg, ApostilleError::WrongMessage);
    Ok(())
}
