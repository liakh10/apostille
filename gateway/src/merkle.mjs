// RFC 6962 / RFC 9162 Merkle tree over leaf hashes (CONTRACT §0). A leaf hash is already sha256(0x00 || "APOSTILLE-1" || receipt),
// i.e. the RFC leaf hash of the data "APOSTILLE-1" || receipt; interior nodes are sha256(0x01 || left || right); the split point is
// the largest power of two below n. The gateway needs the root (for the signed head) and inclusion paths (for /r/:id).
import { sha256 } from './receipt.mjs';

const ONE = Buffer.from([1]);
export const node = (l, r) => sha256(ONE, l, r);
const split = n => { let k = 1; while (k * 2 < n) k *= 2; return k; };

export function root(leaves) {
  if (leaves.length === 0) return sha256(Buffer.alloc(0));
  return mth(leaves, 0, leaves.length);
}
function mth(L, lo, hi) {
  const n = hi - lo;
  if (n === 1) return Buffer.from(L[lo]);
  const k = split(n);
  return node(mth(L, lo, lo + k), mth(L, lo + k, hi));
}

/** Audit path for leaf m (RFC 9162 §2.1.3.1), bottom-up. */
export function proof(leaves, m) {
  if (m < 0 || m >= leaves.length) throw Error('merkle: index out of range');
  const path = [];
  (function walk(lo, hi, m) {
    const n = hi - lo;
    if (n === 1) return;
    const k = split(n);
    if (m < k) { walk(lo, lo + k, m); path.push(mth(leaves, lo + k, hi)); }
    else { walk(lo + k, hi, m - k); path.push(mth(leaves, lo, lo + k)); }
  })(0, leaves.length, m);
  return path;
}

/** RFC 9162 §2.1.3.2 verification. */
export function verifyProof(leaf, index, size, path, expectedRoot) {
  // fuzz FZ-02: index and size are non-negative safe integers with index < size, and a path has at most 32 hashes (the program's
  // PROOF_MAX); a negative index would otherwise alias another position (i mod n) in the bit arithmetic below
  if (!Number.isSafeInteger(index) || !Number.isSafeInteger(size) || index < 0 || size < 1 || index >= size) return false;
  if (!Array.isArray(path) || path.length > 32) return false;
  let fn = index, sn = size - 1, r = Buffer.from(leaf);
  for (const p of path) {
    if (sn === 0) return false;
    if ((fn & 1) === 1 || fn === sn) {
      r = node(p, r);
      if ((fn & 1) === 0) while ((fn & 1) === 0 && fn !== 0) { fn >>= 1; sn >>= 1; }
    } else r = node(r, p);
    fn >>= 1; sn >>= 1;
  }
  return sn === 0 && r.equals(Buffer.from(expectedRoot));
}
