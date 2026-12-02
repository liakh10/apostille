/** CONTRACT §0/§6: RFC 9162 Merkle hashing (leaf prefix 0x00, node prefix 0x01), inclusion and consistency proofs. */
import { equalBytes, fromHex, sha256 } from "./bytes.js";

type Hex = string;
const h = (x: Uint8Array | Hex) => (typeof x === "string" ? fromHex(x) : x);

/** Generic RFC 9162 leaf hash. Apostille leaves (receipt.leafOf) already carry the 0x00 prefix, so they go into the tree as they are. */
export function leafHash(leaf: Uint8Array): Promise<Uint8Array> {
  return sha256(Uint8Array.of(0), leaf);
}
export function nodeHash(left: Uint8Array, right: Uint8Array): Promise<Uint8Array> {
  return sha256(Uint8Array.of(1), left, right);
}

function largestPow2Below(n: number): number {
  let k = 1;
  while (k * 2 < n) k *= 2;
  return k;
}

/** RFC 9162 §2.1.1 MTH over already-hashed leaves. */
export async function merkleRoot(leafHashes: Uint8Array[]): Promise<Uint8Array> {
  if (leafHashes.length === 0) return sha256(new Uint8Array(0));
  if (leafHashes.length === 1) return leafHashes[0];
  const k = largestPow2Below(leafHashes.length);
  return nodeHash(await merkleRoot(leafHashes.slice(0, k)), await merkleRoot(leafHashes.slice(k)));
}

/** RFC 9162 §2.1.3.1 PATH(m, D[n]) over already-hashed leaves. */
export async function inclusionPath(index: number, leafHashes: Uint8Array[]): Promise<Uint8Array[]> {
  const n = leafHashes.length;
  if (index < 0 || index >= n) throw new Error("index out of range");
  if (n === 1) return [];
  const k = largestPow2Below(n);
  if (index < k) return [...(await inclusionPath(index, leafHashes.slice(0, k))), await merkleRoot(leafHashes.slice(k))];
  return [...(await inclusionPath(index - k, leafHashes.slice(k))), await merkleRoot(leafHashes.slice(0, k))];
}

/** RFC 9162 §2.1.4.1 PROOF(m, D[n]) over already-hashed leaves: the consistency proof from size m to size n. */
export async function consistencyProof(m: number, leafHashes: Uint8Array[]): Promise<Uint8Array[]> {
  const n = leafHashes.length;
  if (m < 0 || m > n) throw new Error("size out of range");
  if (m === 0 || m === n) return [];
  return subproof(m, leafHashes, true);
}
async function subproof(m: number, d: Uint8Array[], b: boolean): Promise<Uint8Array[]> {
  const n = d.length;
  if (m === n) return b ? [] : [await merkleRoot(d)];
  const k = largestPow2Below(n);
  if (m <= k) return [...(await subproof(m, d.slice(0, k), b)), await merkleRoot(d.slice(k))];
  return [...(await subproof(m - k, d.slice(k), false)), await merkleRoot(d.slice(0, k))];
}

/** RFC 9162 §2.1.3.2: verify an audit path. */
export async function verifyInclusion(args: {
  leafHash: Uint8Array | Hex; index: number; treeSize: number; path: (Uint8Array | Hex)[]; rootHash: Uint8Array | Hex;
}): Promise<boolean> {
  const { index, treeSize } = args;
  if (!Number.isSafeInteger(index) || !Number.isSafeInteger(treeSize) || index < 0 || index >= treeSize) return false;
  let fn = BigInt(index);
  let sn = BigInt(treeSize - 1);
  let r = h(args.leafHash);
  for (const pRaw of args.path) {
    const p = h(pRaw);
    if (sn === 0n) return false;
    if ((fn & 1n) === 1n || fn === sn) {
      r = await nodeHash(p, r);
      if ((fn & 1n) === 0n) {
        while ((fn & 1n) === 0n && fn !== 0n) {
          fn >>= 1n;
          sn >>= 1n;
        }
      }
    } else {
      r = await nodeHash(r, p);
    }
    fn >>= 1n;
    sn >>= 1n;
  }
  return sn === 0n && equalBytes(r, h(args.rootHash));
}

/** RFC 9162 §2.1.4.2: verify a consistency proof between two tree sizes. */
export async function verifyConsistency(args: {
  size1: number; size2: number; root1: Uint8Array | Hex; root2: Uint8Array | Hex; proof: (Uint8Array | Hex)[];
}): Promise<boolean> {
  const { size1, size2 } = args;
  const root1 = h(args.root1);
  const root2 = h(args.root2);
  const proof = args.proof.map(h);
  if (size1 > size2 || size1 < 0) return false;
  if (size1 === size2) return proof.length === 0 && equalBytes(root1, root2);
  if (size1 === 0) return proof.length === 0;
  if (proof.length === 0) return false;
  let path = proof;
  // if size1 is an exact power of two, prepend root1
  if ((size1 & (size1 - 1)) === 0) path = [root1, ...proof];
  let fn = BigInt(size1 - 1);
  let sn = BigInt(size2 - 1);
  while ((fn & 1n) === 1n) {
    fn >>= 1n;
    sn >>= 1n;
  }
  let fr = path[0];
  let sr = path[0];
  for (const c of path.slice(1)) {
    if (sn === 0n) return false;
    if ((fn & 1n) === 1n || fn === sn) {
      fr = await nodeHash(c, fr);
      sr = await nodeHash(c, sr);
      if ((fn & 1n) === 0n) {
        while ((fn & 1n) === 0n && fn !== 0n) {
          fn >>= 1n;
          sn >>= 1n;
        }
      }
    } else {
      sr = await nodeHash(sr, c);
    }
    fn >>= 1n;
    sn >>= 1n;
  }
  return sn === 0n && equalBytes(fr, root1) && equalBytes(sr, root2);
}

