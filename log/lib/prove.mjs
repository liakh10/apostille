/* The caller's side of the fault proofs (CONTRACT §6–§7): a caller holds a promise (receipt bytes, issue slot, signature).
   `assess` says what the chain shows for it; `prove` sends prove_omission or prove_late with the Ed25519 precompile instruction
   over the 135-byte promise right before it. Equivocation is the witness's (witness/lib/witness.mjs). */
import { leafOf, decodeReceipt, promiseMsg, verifyPromise } from './receipt.mjs';
import { readBatch, splitReceipts } from './batch.mjs';
import { allPaths, verifyInclusion } from './merkle.mjs';
import { fromB58, b58, equal } from './bytes.mjs';

/**
 * @param promise {receipt: Uint8Array (borsh), issueSlot: bigint, sig: Uint8Array(64)}
 * @returns {kind: 'included'|'omission'|'late'|'pending'|'invalid', detail, args?}
 */
export async function assess({ chain, store, promise }) {
  const r = decodeReceipt(promise.receipt);
  const notary = b58(r.notary);
  const leaf = leafOf(promise.receipt);
  const programId = chain.program.toBytes();
  if (!verifyPromise(programId, r.notary, r.batch_seq, r.leaf_index, leaf, BigInt(promise.issueSlot), promise.sig)) return { kind: 'invalid', detail: 'the promise signature does not verify' };
  const n = await chain.notary(notary);
  if (!n) return { kind: 'invalid', detail: 'unknown notary' };
  const slot = BigInt(await chain.slot());
  const deadline = BigInt(promise.issueSlot) + BigInt(n.max_merge_slots);
  const base = { notary, seq: r.batch_seq, index: r.leaf_index, leaf, batchLog: n.batch_log, msg: promiseMsg(programId, r.notary, r.batch_seq, r.leaf_index, leaf, BigInt(promise.issueSlot)) };
  if (r.batch_seq >= BigInt(n.next_seq)) return slot > deadline ? { kind: 'late', detail: `batch ${r.batch_seq} not on chain ${slot - deadline} slots after the deadline`, ...base } : { kind: 'pending', detail: `due by slot ${deadline}`, ...base };
  const ring = await chain.batchLog(n.batch_log);
  const e = ring?.entry(r.batch_seq);
  if (!e) return { kind: 'pending', detail: 'the batch left the ring: prove against its epoch (not automated here)', ...base };
  if (e.posted_slot > deadline) return { kind: 'late', detail: `batch posted at ${e.posted_slot}, due by ${deadline}`, ...base };
  if (r.leaf_index >= e.size) return { kind: 'omission', detail: `batch has ${e.size} leaves, promised index ${r.leaf_index}`, other: new Uint8Array(32), proof: [], ...base };
  // what the chain's root holds at the index: from the store, checked against the chain root
  const b = await readBatch(store, notary, r.batch_seq);
  if (!b?.receiptsRaw) return { kind: 'pending', detail: 'the batch data is not in the log store: cannot show the other leaf', ...base };
  const leaves = splitReceipts(b.receiptsRaw).map(leafOf);
  const t = allPaths(leaves);
  if (!equal(t.root, e.root) || leaves.length !== e.size) return { kind: 'pending', detail: 'the published batch does not hash to the on-chain root (data withheld): the batch stays unwitnessed', ...base };
  const other = leaves[r.leaf_index];
  if (equal(other, leaf)) return { kind: 'included', detail: 'the promised leaf is in the batch', proof: t.paths[r.leaf_index], ...base };
  if (!verifyInclusion(other, r.leaf_index, e.size, t.paths[r.leaf_index], e.root)) return { kind: 'pending', detail: 'internal: path does not verify' };
  return { kind: 'omission', detail: `the batch holds another leaf at index ${r.leaf_index}`, other, proof: t.paths[r.leaf_index], ...base };
}

/** sends the proof for an `assess` result of kind omission or late; returns the signature */
export async function prove({ chain, promise, a, prover, recipient = prover.publicKey }) {
  const common = { prover: prover.publicKey, recipient, notary: a.notary, batchLog: a.batchLog, promiseMsg: a.msg, promiseSig: promise.sig, seq: a.seq, index: a.index, leaf: a.leaf, issueSlot: BigInt(promise.issueSlot) };
  if (a.kind === 'omission') return chain.send(chain.proveOmissionIxs({ ...common, other: a.other, proof: a.proof }), [prover]);
  if (a.kind === 'late') return chain.send(chain.proveLateIxs(common), [prover]);
  throw new Error(`nothing to prove: ${a.kind}`);
}
export { fromB58 };
