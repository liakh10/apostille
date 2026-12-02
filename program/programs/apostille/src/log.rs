//! The BatchLog's raw entries (CONTRACT §1). After the 8-byte discriminator and the 64-byte header come `RING` batch entries of 96
//! bytes (slot `seq % RING`), then `CRING` cosign entries of 120 bytes (slot `seq % CRING`). All integers little-endian.
//!
//! batch entry:  seq u64 @0 · root [32] @8 · size u32 @40 · cosigns u8 @44 · state u8 @45 (1 = posted) · pad 2 · posted_slot u64 @48 ·
//!               signers_hash [32] @56 · bond_sum u64 @88 (the cosigners' bonds when they cosigned)
//! cosign entry: seq u64 @0 · signers [u32; 16] @8 (witness indexes) · n u8 @72 · earned u8 @73 · pad 6 · budget u64 @80 (the batch's
//!               witness budget, split among its first cosign_k cosigners) · seed [32] @88 (the sample seed, zero until the first cosign)

use anchor_lang::prelude::*;

use crate::errors::ApostilleError;
use crate::state::*;

const RING_AT: usize = 8 + LOG_HEADER;
const CRING_AT: usize = RING_AT + RING * ENTRY_LEN;

#[derive(Clone, Copy, Default)]
pub struct Entry {
    pub seq: u64,
    pub root: [u8; 32],
    pub size: u32,
    pub cosigns: u8,
    pub posted: bool,
    pub posted_slot: u64,
    pub signers_hash: [u8; 32],
    pub bond_sum: u64,
}

#[derive(Clone, Copy, Default)]
pub struct CEntry {
    pub seq: u64,
    pub signers: [u32; COSIGN_SLOTS],
    pub n: u8,
    pub earned: u8,
    pub budget: u64,
    pub seed: [u8; 32],
}

fn u64_at(d: &[u8], at: usize) -> u64 {
    u64::from_le_bytes(d[at..at + 8].try_into().unwrap())
}
fn u32_at(d: &[u8], at: usize) -> u32 {
    u32::from_le_bytes(d[at..at + 4].try_into().unwrap())
}

/// Checks the account is a bound BatchLog of `notary`: this program's, the exact size, the discriminator, the header.
pub fn check(info: &AccountInfo, notary: &Pubkey) -> Result<()> {
    require_keys_eq!(*info.owner, crate::ID, ApostilleError::BadBatchLog);
    let d = info.try_borrow_data()?;
    require!(d.len() == batch_log_space(), ApostilleError::BadBatchLog);
    require!(d[..8] == *BatchLog::DISCRIMINATOR, ApostilleError::BadBatchLog);
    require!(d[8..40] == notary.to_bytes(), ApostilleError::BadBatchLog);
    require!(u32_at(&d, 40) as usize == RING && u32_at(&d, 44) as usize == CRING, ApostilleError::BadBatchLog);
    Ok(())
}

pub fn get(d: &[u8], seq: u64) -> Entry {
    let at = RING_AT + (seq as usize % RING) * ENTRY_LEN;
    Entry {
        seq: u64_at(d, at),
        root: d[at + 8..at + 40].try_into().unwrap(),
        size: u32_at(d, at + 40),
        cosigns: d[at + 44],
        posted: d[at + 45] == 1,
        posted_slot: u64_at(d, at + 48),
        signers_hash: d[at + 56..at + 88].try_into().unwrap(),
        bond_sum: u64_at(d, at + 88),
    }
}

/// The ring entry of `seq` if the ring still holds it.
pub fn find(d: &[u8], seq: u64) -> Option<Entry> {
    let e = get(d, seq);
    (e.posted && e.seq == seq).then_some(e)
}

pub fn put(d: &mut [u8], e: &Entry) {
    let at = RING_AT + (e.seq as usize % RING) * ENTRY_LEN;
    d[at..at + 8].copy_from_slice(&e.seq.to_le_bytes());
    d[at + 8..at + 40].copy_from_slice(&e.root);
    d[at + 40..at + 44].copy_from_slice(&e.size.to_le_bytes());
    d[at + 44] = e.cosigns;
    d[at + 45] = e.posted as u8;
    d[at + 46] = 0;
    d[at + 47] = 0;
    d[at + 48..at + 56].copy_from_slice(&e.posted_slot.to_le_bytes());
    d[at + 56..at + 88].copy_from_slice(&e.signers_hash);
    d[at + 88..at + 96].copy_from_slice(&e.bond_sum.to_le_bytes());
}

pub fn cget(d: &[u8], seq: u64) -> CEntry {
    let at = CRING_AT + (seq as usize % CRING) * CENTRY_LEN;
    let mut signers = [0u32; COSIGN_SLOTS];
    for (i, s) in signers.iter_mut().enumerate() {
        *s = u32_at(d, at + 8 + 4 * i);
    }
    CEntry { seq: u64_at(d, at), signers, n: d[at + 72], earned: d[at + 73], budget: u64_at(d, at + 80), seed: d[at + 88..at + 120].try_into().unwrap() }
}

pub fn cput(d: &mut [u8], seq: u64, c: &CEntry) {
    let at = CRING_AT + (seq as usize % CRING) * CENTRY_LEN;
    d[at..at + 8].copy_from_slice(&seq.to_le_bytes());
    for (i, s) in c.signers.iter().enumerate() {
        d[at + 8 + 4 * i..at + 12 + 4 * i].copy_from_slice(&s.to_le_bytes());
    }
    d[at + 72] = c.n;
    d[at + 73] = c.earned;
    d[at + 74..at + 80].fill(0);
    d[at + 80..at + 88].copy_from_slice(&c.budget.to_le_bytes());
    d[at + 88..at + 120].copy_from_slice(&c.seed);
}
