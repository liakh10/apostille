/* RFC 9162 §2.1 Merkle trees (CONTRACT §6). Batch trees take the receipt leaves as they are (a receipt leaf already is
   sha256(0x00 ‖ "APOSTILLE-1" ‖ borsh)), interior nodes are sha256(0x01 ‖ l ‖ r), the split is at the largest power of
   two below n. Inclusion proofs (§2.1.3) and consistency proofs (§2.1.4), both built and checked. Pure functions. */
import { sha256, equal } from './bytes.mjs';

const ONE = Uint8Array.of(1);
export const nodeHash = (l, r) => sha256(ONE, l, r);
const split = n => { let k = 1; while (k * 2 < n) k *= 2; return k; };

/** MTH over leaf hashes [lo, hi); empty = sha256("") per RFC (never posted: batches have at least one leaf) */
export function root(hashes, lo = 0, hi = hashes.length) {
  const n = hi - lo;
  if (n === 0) return sha256();
  if (n === 1) return hashes[lo];
  // iterative level-by-level build gives the same tree as the recursive split for RFC 9162 and runs in O(n)
  let level = hashes.slice(lo, hi);
  while (level.length > 1) {
    const next = [];
    for (let i = 0; i + 1 < level.length; i += 2) next.push(nodeHash(level[i], level[i + 1]));
    if (level.length % 2) next.push(level[level.length - 1]);
    level = next;
  }
  return level[0];
}

/** PATH(m, D[lo:hi]), bottom-up */
export function inclusionPath(hashes, m, lo = 0, hi = hashes.length) {
  const n = hi - lo;
  if (m < 0 || m >= n) throw new Error(`index ${m} outside a tree of ${n}`);
  if (n <= 1) return [];
  const k = split(n);
  return m < k ? [...inclusionPath(hashes, m, lo, lo + k), root(hashes, lo + k, hi)]
               : [...inclusionPath(hashes, m - k, lo + k, hi), root(hashes, lo, lo + k)];
}

/** all paths of a tree at once (the witness and the log server want many): O(n log n) */
export function allPaths(hashes) {
  const n = hashes.length;
  const paths = Array.from({ length: n }, () => []);
  const rec = (lo, hi) => {
    const len = hi - lo;
    if (len <= 1) return hashes[lo];
    const k = split(len);
    const l = rec(lo, lo + k), r = rec(lo + k, hi);
    for (let i = lo; i < lo + k; i++) paths[i].push(r);
    for (let i = lo + k; i < hi; i++) paths[i].push(l);
    return nodeHash(l, r);
  };
  const top = n ? rec(0, n) : sha256();
  return { root: top, paths };
}

/** RFC 9162 §2.1.3.2 */
export function verifyInclusion(leaf, index, size, path, expected) {
  if (!Number.isInteger(index) || !Number.isInteger(size) || index < 0 || index >= size) return false;
  let fn = index, sn = size - 1, r = leaf;
  for (const p of path) {
    if (sn === 0) return false;
    if (fn % 2 === 1 || fn === sn) {
      r = nodeHash(p, r);
      while (fn % 2 === 0 && fn !== 0) { fn >>= 1; sn >>= 1; }
    } else r = nodeHash(r, p);
    fn >>= 1; sn >>= 1;
  }
  return sn === 0 && equal(r, expected);
}

/** the root a path implies (used by the fault prover to show what the chain's root holds at an index) */
export function rootFromPath(leaf, index, size, path) {
  let fn = index, sn = size - 1, r = leaf;
  for (const p of path) {
    if (fn % 2 === 1 || fn === sn) {
      r = nodeHash(p, r);
      while (fn % 2 === 0 && fn !== 0) { fn >>= 1; sn >>= 1; }
    } else r = nodeHash(r, p);
    fn >>= 1; sn >>= 1;
  }
  return sn === 0 ? r : null;
}

/** PROOF(m, D[0:n]) per §2.1.4.1 */
export function consistencyProof(hashes, m, n = hashes.length) {
  if (m === 0 || m === n) return [];
  const sub = (m, lo, hi, complete) => {
    const len = hi - lo;
    if (m === len) return complete ? [] : [root(hashes, lo, hi)];
    const k = split(len);
    return m <= k ? [...sub(m, lo, lo + k, complete), root(hashes, lo + k, hi)]
                  : [...sub(m - k, lo + k, hi, false), root(hashes, lo, lo + k)];
  };
  return sub(m, 0, n, true);
}

/** §2.1.4.2 */
export function verifyConsistency(m, n, oldRoot, newRoot, proof) {
  if (m > n) return false;
  if (m === n) return proof.length === 0 && equal(oldRoot, newRoot);
  if (m === 0) return proof.length === 0;
  let p = [...proof];
  if ((m & (m - 1)) === 0) p = [oldRoot, ...p];
  if (p.length === 0) return false;
  let fn = m - 1, sn = n - 1;
  while (fn % 2 === 1) { fn >>= 1; sn >>= 1; }
  let fr = p[0], sr = p[0];
  for (const c of p.slice(1)) {
    if (sn === 0) return false;
    if (fn % 2 === 1 || fn === sn) {
      fr = nodeHash(c, fr); sr = nodeHash(c, sr);
      while (fn % 2 === 0 && fn !== 0) { fn >>= 1; sn >>= 1; }
    } else sr = nodeHash(sr, c);
    fn >>= 1; sn >>= 1;
  }
  return sn === 0 && equal(fr, oldRoot) && equal(sr, newRoot);
}
