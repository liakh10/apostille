// RFC 9162 §2.1 Merkle tree (CONTRACT §0: leaf prefix 0x00, node prefix 0x01), written from the RFC text. Leaves passed in are
// already leaf hashes (the APOSTILLE-1 leaf is sha256(0x00 || ...)), so MTH of one leaf is that leaf. Two independent root
// computations (the recursive definition and a stack fold) are kept so the suites can check one against the other.
import { sha256 } from '../lib/rng.mjs';

const ONE = Buffer.from([1]);
export const node = (l, r) => sha256(ONE, l, r);
export const EMPTY_ROOT = sha256(Buffer.alloc(0)); // MTH({}) = SHA-256() (OPEN(6): may a batch have size 0?)
const split = n => { let k = 1; while (k * 2 < n) k *= 2; return k; }; // largest power of two < n (n > 1)

/** MTH(D[0:n]) by the recursive definition */
export function mth(leaves) {
  const n = leaves.length;
  if (n === 0) return EMPTY_ROOT;
  if (n === 1) return Buffer.from(leaves[0]);
  const k = split(n);
  return node(mth(leaves.slice(0, k)), mth(leaves.slice(k)));
}

/** the same root by a left-to-right stack fold (how an append-only batcher computes it) */
export function foldRoot(leaves) {
  if (!leaves.length) return EMPTY_ROOT;
  const stack = []; // [hash, height]
  for (const l of leaves) {
    let h = Buffer.from(l), ht = 0;
    while (stack.length && stack[stack.length - 1][1] === ht) { h = node(stack.pop()[0], h); ht++; }
    stack.push([h, ht]);
  }
  let h = stack.pop()[0];
  while (stack.length) h = node(stack.pop()[0], h);
  return h;
}

/** PATH(m, D[0:n]) — RFC 9162 §2.1.3.1 */
export function inclusionPath(m, leaves) {
  const n = leaves.length;
  if (m < 0 || m >= n) throw new RangeError('index');
  if (n === 1) return [];
  const k = split(n);
  return m < k ? [...inclusionPath(m, leaves.slice(0, k)), mth(leaves.slice(k))]
    : [...inclusionPath(m - k, leaves.slice(k)), mth(leaves.slice(0, k))];
}

/** RFC 9162 §2.1.3.2 verification; returns true/false, never throws */
export function verifyInclusion(leafHash, index, size, path, root) {
  if (!Number.isInteger(index) || !Number.isInteger(size) || index < 0 || index >= size) return false;
  if (!Array.isArray(path) || path.some(p => !p || p.length !== 32)) return false;
  let fn = index, sn = size - 1, r = Buffer.from(leafHash);
  for (const p of path) {
    if (sn === 0) return false;
    if ((fn & 1) || fn === sn) {
      r = node(p, r);
      if (!(fn & 1)) while (!(fn & 1) && fn !== 0) { fn >>>= 1; sn >>>= 1; }
    } else r = node(r, p);
    fn >>>= 1; sn >>>= 1;
  }
  return sn === 0 && r.equals(Buffer.from(root));
}

/** root recomputed from a path (helper for the "loose verifier" mutation checks); null when the path shape is wrong */
export function rootFromPath(leafHash, index, size, path) {
  if (index < 0 || index >= size) return null;
  let fn = index, sn = size - 1, r = Buffer.from(leafHash);
  for (const p of path) {
    if (sn === 0) return null;
    if ((fn & 1) || fn === sn) { r = node(p, r); if (!(fn & 1)) while (!(fn & 1) && fn !== 0) { fn >>>= 1; sn >>>= 1; } }
    else r = node(r, p);
    fn >>>= 1; sn >>>= 1;
  }
  return sn === 0 ? r : null;
}

/** PROOF(m, D[0:n]) — RFC 9162 §2.1.4.1 (consistency between a size-m and a size-n tree, 0 < m <= n) */
export function consistencyProof(m, leaves) {
  const n = leaves.length;
  if (!(m > 0 && m <= n)) throw new RangeError('sizes');
  const sub = (m, D, b) => {
    const n = D.length;
    if (m === n) return b ? [] : [mth(D)];
    const k = split(n);
    return m <= k ? [...sub(m, D.slice(0, k), b), mth(D.slice(k))] : [...sub(m - k, D.slice(k), false), mth(D.slice(0, k))];
  };
  return sub(m, leaves, true);
}

/** RFC 9162 §2.1.4.2 */
export function verifyConsistency(m, n, first, second, proof) {
  if (!(Number.isInteger(m) && Number.isInteger(n) && m > 0 && m <= n)) return false;
  if (m === n) return proof.length === 0 && Buffer.from(first).equals(Buffer.from(second));
  if (!proof.length) return false;
  let p = [...proof];
  if ((m & (m - 1)) === 0) p = [Buffer.from(first), ...p];
  let fn = m - 1, sn = n - 1;
  while (fn & 1) { fn >>>= 1; sn >>>= 1; }
  let fr = Buffer.from(p[0]), sr = Buffer.from(p[0]);
  for (const c of p.slice(1)) {
    if (sn === 0) return false;
    if ((fn & 1) || fn === sn) {
      fr = node(c, fr); sr = node(c, sr);
      if (!(fn & 1)) while (!(fn & 1) && fn !== 0) { fn >>>= 1; sn >>>= 1; }
    } else sr = node(sr, c);
    fn >>>= 1; sn >>>= 1;
  }
  return fr.equals(Buffer.from(first)) && sr.equals(Buffer.from(second)) && sn === 0;
}
