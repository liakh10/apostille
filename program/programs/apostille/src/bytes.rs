//! The bytes every part agrees on (CONTRACT §0 and §3): the APOSTILLE-1 receipt encoding, its leaf, the RFC 6962 / RFC 9162 Merkle
//! tree (leaf prefix 0x00, node prefix 0x01), the signed promise and head messages, the batch leaf an epoch folds, and the cosign sample
//! index. Nothing here touches an account: `test/vectors.json` pins every function byte for byte.

use anchor_lang::prelude::*;

use crate::errors::ApostilleError;

pub const TAG_LEAF: &[u8] = b"APOSTILLE-1";
pub const TAG_PROMISE: &[u8] = b"APOSTILLE-PROMISE-2";
pub const TAG_HEAD: &[u8] = b"APOSTILLE-HEAD-2";
pub const TAG_NOTARY: &[u8] = b"APOSTILLE-NOTARY-1";
pub const TAG_COSIGN: &[u8] = b"APOSTILLE-COSIGN-2";
pub const TAG_BATCH: &[u8] = b"APOSTILLE-BATCH-2";
pub const TAG_SETTLE: &[u8] = b"APOSTILLE-SETTLE-2";
pub const TAG_RESERVE: &[u8] = b"APOSTILLE-RESERVE-1";

pub const RECEIPT_VERSION: u8 = 1;
pub const MODEL_MAX: usize = 64;
/// The receipt without its two model strings (their u8 length prefixes included).
pub const RECEIPT_FIXED: usize = 277;
pub const RECEIPT_MAX: usize = RECEIPT_FIXED + 2 * MODEL_MAX;
/// Merkle proofs are at most this many hashes (trees of up to 2^32 leaves).
pub const PROOF_MAX: usize = 32;

/// A2-09: every signed message carries the cluster `domain` (Config.domain, the cluster's genesis hash set at init_config) right after
/// the program id, so a message signed for one cluster never counts on another.
pub const PROMISE_LEN: usize = 19 + 32 + 32 + 32 + 8 + 4 + 32 + 8;
pub const HEAD_LEN: usize = 16 + 32 + 32 + 32 + 8 + 4 + 32 + 8 + 8;
pub const SETTLE_LEN: usize = 18 + 32 + 32 + 32 + 8 + 8 * 4 + 32;
pub const RESERVE_LEN: usize = 19 + 32 + 32 + 32 + 8 + 8;

/// flags (u16): bit 0 streamed, 1 salted, 2 published, 3-4 grade (0 B, 1 A, 2 A+), 5 upstream_error, 6 exempt (holder quota),
/// 7 x402 (paid per call, no tab); bits 8-15 reserved and zero in version 1.
pub const FLAG_STREAMED: u16 = 1 << 0;
pub const FLAG_SALTED: u16 = 1 << 1;
pub const FLAG_PUBLISHED: u16 = 1 << 2;
pub const FLAG_UPSTREAM_ERROR: u16 = 1 << 5;
pub const FLAG_EXEMPT: u16 = 1 << 6;
pub const FLAG_X402: u16 = 1 << 7;
pub const FLAGS_RESERVED: u16 = 0xFF00;

pub fn sha256(parts: &[&[u8]]) -> [u8; 32] {
    solana_sha256_hasher::hashv(parts).to_bytes()
}

/// A decoded APOSTILLE-1 receipt; the model strings borrow the encoded bytes.
pub struct Receipt<'a> {
    pub version: u8,
    pub notary: Pubkey,
    pub batch_seq: u64,
    pub leaf_index: u32,
    pub provider_id: u16,
    pub endpoint_id: u16,
    pub model_requested: &'a [u8],
    pub model_reported: &'a [u8],
    pub request_commit: [u8; 32],
    pub response_commit: [u8; 32],
    pub usage_in: u32,
    pub usage_out: u32,
    pub provider_request_id_hash: [u8; 32],
    pub tls_spki_hash: [u8; 32],
    pub after_blockhash: [u8; 32],
    pub after_slot: u64,
    pub t_start_ms: u64,
    pub t_end_ms: u64,
    pub tab: Pubkey,
    pub flags: u16,
}

impl Receipt<'_> {
    pub fn grade(&self) -> u8 {
        ((self.flags >> 3) & 3) as u8
    }
}

struct Rd<'a> {
    b: &'a [u8],
    at: usize,
}

impl<'a> Rd<'a> {
    fn take(&mut self, n: usize) -> Result<&'a [u8]> {
        let end = self.at.checked_add(n).ok_or(ApostilleError::BadReceipt)?;
        require!(end <= self.b.len(), ApostilleError::BadReceipt);
        let s = &self.b[self.at..end];
        self.at = end;
        Ok(s)
    }
    fn u8(&mut self) -> Result<u8> {
        Ok(self.take(1)?[0])
    }
    fn u16(&mut self) -> Result<u16> {
        Ok(u16::from_le_bytes(self.take(2)?.try_into().unwrap()))
    }
    fn u32(&mut self) -> Result<u32> {
        Ok(u32::from_le_bytes(self.take(4)?.try_into().unwrap()))
    }
    fn u64(&mut self) -> Result<u64> {
        Ok(u64::from_le_bytes(self.take(8)?.try_into().unwrap()))
    }
    fn h(&mut self) -> Result<[u8; 32]> {
        Ok(self.take(32)?.try_into().unwrap())
    }
    fn s(&mut self) -> Result<&'a [u8]> {
        let n = self.u8()? as usize;
        require!(n <= MODEL_MAX, ApostilleError::BadReceipt);
        self.take(n)
    }
}

/// Decodes the exact APOSTILLE-1 encoding (CONTRACT §3): version 1, model strings of at most 64 bytes, reserved flag bits zero, a grade
/// of 0..=2 and no trailing byte.
pub fn parse_receipt(b: &[u8]) -> Result<Receipt<'_>> {
    require!(b.len() >= RECEIPT_FIXED && b.len() <= RECEIPT_MAX, ApostilleError::BadReceipt);
    let mut r = Rd { b, at: 0 };
    let version = r.u8()?;
    require!(version == RECEIPT_VERSION, ApostilleError::BadReceipt);
    let notary = Pubkey::new_from_array(r.h()?);
    let batch_seq = r.u64()?;
    let leaf_index = r.u32()?;
    let provider_id = r.u16()?;
    let endpoint_id = r.u16()?;
    let model_requested = r.s()?;
    let model_reported = r.s()?;
    let out = Receipt {
        version,
        notary,
        batch_seq,
        leaf_index,
        provider_id,
        endpoint_id,
        model_requested,
        model_reported,
        request_commit: r.h()?,
        response_commit: r.h()?,
        usage_in: r.u32()?,
        usage_out: r.u32()?,
        provider_request_id_hash: r.h()?,
        tls_spki_hash: r.h()?,
        after_blockhash: r.h()?,
        after_slot: r.u64()?,
        t_start_ms: r.u64()?,
        t_end_ms: r.u64()?,
        tab: Pubkey::new_from_array(r.h()?),
        flags: r.u16()?,
    };
    require!(r.at == b.len(), ApostilleError::BadReceipt);
    require!(out.flags & FLAGS_RESERVED == 0 && out.grade() <= 2, ApostilleError::BadReceipt);
    Ok(out)
}

/// leaf = sha256(0x00 || "APOSTILLE-1" || receipt bytes)
pub fn leaf_hash(receipt: &[u8]) -> [u8; 32] {
    sha256(&[&[0u8], TAG_LEAF, receipt])
}

pub fn node_hash(l: &[u8; 32], r: &[u8; 32]) -> [u8; 32] {
    sha256(&[&[1u8], l, r])
}

/// RFC 9162 §2.1.3.2: the root an inclusion proof of `leaf` at `index` in a tree of `size` leaves leads to, or None when the proof
/// cannot be one (wrong length or index out of range).
pub fn root_from_proof(index: u64, size: u64, leaf: &[u8; 32], proof: &[[u8; 32]]) -> Option<[u8; 32]> {
    if index >= size || proof.len() > PROOF_MAX {
        return None;
    }
    let (mut fnn, mut sn) = (index, size - 1);
    let mut r = *leaf;
    for p in proof {
        if sn == 0 {
            return None;
        }
        if fnn & 1 == 1 || fnn == sn {
            r = node_hash(p, &r);
            if fnn & 1 == 0 {
                while fnn & 1 == 0 && fnn != 0 {
                    fnn >>= 1;
                    sn >>= 1;
                }
            }
        } else {
            r = node_hash(&r, p);
        }
        fnn >>= 1;
        sn >>= 1;
    }
    if sn != 0 {
        return None;
    }
    Some(r)
}

/// The RFC 6962 root of leaf hashes given in order, streamed with O(log n) memory (equal-height subtrees merge as they complete, the
/// rest fold from the right): the same root as the recursive definition for any n >= 1.
pub struct Streamer {
    stack: [([u8; 32], u8); 33],
    n: usize,
}

impl Streamer {
    pub fn new() -> Self {
        Streamer { stack: [([0u8; 32], 0u8); 33], n: 0 }
    }
    pub fn push(&mut self, leaf: [u8; 32]) {
        self.stack[self.n] = (leaf, 0);
        self.n += 1;
        while self.n >= 2 && self.stack[self.n - 1].1 == self.stack[self.n - 2].1 {
            let (r, h) = self.stack[self.n - 1];
            let (l, _) = self.stack[self.n - 2];
            self.stack[self.n - 2] = (node_hash(&l, &r), h + 1);
            self.n -= 1;
        }
    }
    pub fn root(&self) -> Option<[u8; 32]> {
        if self.n == 0 {
            return None;
        }
        let mut r = self.stack[self.n - 1].0;
        for i in (0..self.n - 1).rev() {
            r = node_hash(&self.stack[i].0, &r);
        }
        Some(r)
    }
}

/// promise message (167 bytes) = "APOSTILLE-PROMISE-2" || program_id || domain || notary || batch_seq u64 || leaf_index u32 || leaf ||
/// issue_slot u64. The notary signs it when the leaf is final; the batch is due by issue_slot + max_merge_slots.
pub fn promise_msg(program: &Pubkey, domain: &[u8; 32], notary: &Pubkey, seq: u64, index: u32, leaf: &[u8; 32], issue_slot: u64) -> [u8; PROMISE_LEN] {
    let mut m = [0u8; PROMISE_LEN];
    let mut w = W { m: &mut m, at: 0 };
    w.put(TAG_PROMISE);
    w.put(program.as_ref());
    w.put(domain);
    w.put(notary.as_ref());
    w.put(&seq.to_le_bytes());
    w.put(&index.to_le_bytes());
    w.put(leaf);
    w.put(&issue_slot.to_le_bytes());
    m
}

/// head message (172 bytes) = "APOSTILLE-HEAD-2" || program_id || domain || notary || batch_seq u64 || size u32 || root ||
/// first_after_slot u64 || last_after_slot u64. `post_batch` posts exactly a signed head (the Ed25519 instruction right before it).
#[allow(clippy::too_many_arguments)]
pub fn head_msg(program: &Pubkey, domain: &[u8; 32], notary: &Pubkey, seq: u64, size: u32, root: &[u8; 32], first_after: u64, last_after: u64) -> [u8; HEAD_LEN] {
    let mut m = [0u8; HEAD_LEN];
    let mut w = W { m: &mut m, at: 0 };
    w.put(TAG_HEAD);
    w.put(program.as_ref());
    w.put(domain);
    w.put(notary.as_ref());
    w.put(&seq.to_le_bytes());
    w.put(&size.to_le_bytes());
    w.put(root);
    w.put(&first_after.to_le_bytes());
    w.put(&last_after.to_le_bytes());
    m
}

/// settle message (186 bytes) = "APOSTILLE-SETTLE-2" || program_id || domain || tab || tab generation (its opened_slot) u64 ||
/// paid_calls u64 || exempt_calls u64 || tokens_in u64 || tokens_out u64 || meter_root. Cumulative counts: a replay moves nothing; the
/// generation keeps a closed-and-reopened tab at the same address from old messages.
#[allow(clippy::too_many_arguments)]
pub fn settle_msg(program: &Pubkey, domain: &[u8; 32], tab: &Pubkey, generation: u64, paid: u64, exempt: u64, tin: u64, tout: u64, meter_root: &[u8; 32]) -> [u8; SETTLE_LEN] {
    let mut m = [0u8; SETTLE_LEN];
    let mut w = W { m: &mut m, at: 0 };
    w.put(TAG_SETTLE);
    w.put(program.as_ref());
    w.put(domain);
    w.put(tab.as_ref());
    for v in [generation, paid, exempt, tin, tout] {
        w.put(&v.to_le_bytes());
    }
    w.put(meter_root);
    m
}

/// reserve message (131 bytes) = "APOSTILLE-RESERVE-1" || program_id || domain || tab || tab generation u64 || reserved u64 (the
/// notary's cumulative reservation of the tab's deposit, A2-04/A2-16).
pub fn reserve_msg(program: &Pubkey, domain: &[u8; 32], tab: &Pubkey, generation: u64, reserved: u64) -> [u8; RESERVE_LEN] {
    let mut m = [0u8; RESERVE_LEN];
    let mut w = W { m: &mut m, at: 0 };
    w.put(TAG_RESERVE);
    w.put(program.as_ref());
    w.put(domain);
    w.put(tab.as_ref());
    w.put(&generation.to_le_bytes());
    w.put(&reserved.to_le_bytes());
    m
}

struct W<'a> {
    m: &'a mut [u8],
    at: usize,
}
impl W<'_> {
    fn put(&mut self, b: &[u8]) {
        self.m[self.at..self.at + b.len()].copy_from_slice(b);
        self.at += b.len();
    }
}

/// The batch leaf an epoch folds: sha256(0x00 || "APOSTILLE-BATCH-2" || seq u64 || size u32 || root || posted_slot u64 || cosigns u8
/// || signers_hash)
pub fn batch_leaf(seq: u64, size: u32, root: &[u8; 32], posted_slot: u64, cosigns: u8, signers_hash: &[u8; 32]) -> [u8; 32] {
    sha256(&[&[0u8], TAG_BATCH, &seq.to_le_bytes(), &size.to_le_bytes(), root, &posted_slot.to_le_bytes(), &[cosigns], signers_hash])
}

/// The cosigner chain: h0 = 32 zero bytes, h(i+1) = sha256(h(i) || witness pubkey).
pub fn signers_next(h: &[u8; 32], witness: &Pubkey) -> [u8; 32] {
    sha256(&[h, witness.as_ref()])
}

/// The leaf a witness must show for a batch (AP-16): u32_le(sha256("APOSTILLE-COSIGN-2" || seed || root || witness)[0..4]) mod size,
/// seed = the SlotHashes hash of the oldest slot >= posted_slot + cosign_delay (kept in the cosign entry from the first cosign on).
pub fn sample_index(seed: &[u8; 32], root: &[u8; 32], witness: &Pubkey, size: u32) -> u32 {
    let h = sha256(&[TAG_COSIGN, seed, root, witness.as_ref()]);
    u32::from_le_bytes(h[..4].try_into().unwrap()) % size
}

/// The attestation binding (CONTRACT §5): report_data[0..32] = sha256("APOSTILLE-NOTARY-1" || program_id || notary)
pub fn notary_report_data(program: &Pubkey, notary: &Pubkey) -> [u8; 32] {
    sha256(&[TAG_NOTARY, program.as_ref(), notary.as_ref()])
}

#[cfg(test)]
mod tests {
    use super::*;

    fn mth(leaves: &[[u8; 32]]) -> [u8; 32] {
        if leaves.len() == 1 {
            return leaves[0];
        }
        let mut k = 1;
        while k * 2 < leaves.len() {
            k *= 2;
        }
        node_hash(&mth(&leaves[..k]), &mth(&leaves[k..]))
    }
    fn path(m: usize, leaves: &[[u8; 32]]) -> Vec<[u8; 32]> {
        let n = leaves.len();
        if n == 1 {
            return vec![];
        }
        let mut k = 1;
        while k * 2 < n {
            k *= 2;
        }
        if m < k {
            let mut p = path(m, &leaves[..k]);
            p.push(mth(&leaves[k..]));
            p
        } else {
            let mut p = path(m - k, &leaves[k..]);
            p.push(mth(&leaves[..k]));
            p
        }
    }

    #[test]
    fn stream_and_proofs_match_rfc() {
        for n in 1..=70usize {
            let leaves: Vec<[u8; 32]> = (0..n).map(|i| sha256(&[&(i as u64).to_le_bytes()])).collect();
            let root = mth(&leaves);
            let mut s = Streamer::new();
            leaves.iter().for_each(|l| s.push(*l));
            assert_eq!(s.root().unwrap(), root, "stream n={n}");
            for m in 0..n {
                let p = path(m, &leaves);
                assert_eq!(root_from_proof(m as u64, n as u64, &leaves[m], &p), Some(root), "proof n={n} m={m}");
                if !p.is_empty() {
                    let mut bad = p.clone();
                    bad[0][0] ^= 1;
                    assert_ne!(root_from_proof(m as u64, n as u64, &leaves[m], &bad), Some(root));
                    assert_ne!(root_from_proof(m as u64, n as u64, &leaves[m], &p[..p.len() - 1]), Some(root));
                }
                assert_eq!(root_from_proof(n as u64, n as u64, &leaves[m], &p), None);
            }
        }
    }

    #[test]
    fn receipt_roundtrip_bounds() {
        let mut b = vec![1u8];
        b.extend([7u8; 32]);
        b.extend(5u64.to_le_bytes());
        b.extend(3u32.to_le_bytes());
        b.extend(1u16.to_le_bytes());
        b.extend(1u16.to_le_bytes());
        b.push(4);
        b.extend(b"abcd");
        b.push(0);
        b.extend([0u8; 32 * 2 + 8 + 32 * 3 + 24 + 32]);
        b.extend((1u16 << 3).to_le_bytes());
        let r = parse_receipt(&b).unwrap();
        assert_eq!((r.batch_seq, r.leaf_index, r.model_requested, r.grade()), (5, 3, &b"abcd"[..], 1));
        assert_eq!(b.len(), RECEIPT_FIXED + 4);
        let mut t = b.clone();
        t.push(0);
        assert!(parse_receipt(&t).is_err());
        let mut f = b.clone();
        let n = f.len();
        f[n - 1] = 1;
        assert!(parse_receipt(&f).is_err());
        let mut g = b.clone();
        g[n - 2] = 3 << 3;
        assert!(parse_receipt(&g).is_err());
    }
}
