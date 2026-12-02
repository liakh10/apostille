/* The caller's side of the fault proofs (CONTRACT §6–§7): a caller holds a promise (receipt bytes, issue slot, signature).
   `assess` says what the chain shows for it; `prove` sends prove_omission or prove_late with the Ed25519 precompile instruction
   over the 135-byte promise right before it. Equivocation is the witness's (witness/lib/witness.mjs). */
import { leafOf, decodeReceipt, promiseMsg, verifyPromise } from './receipt.mjs';
import { readBatch, splitReceipts } from './batch.mjs';
import { allPaths, verifyInclusion, inclusionPath } from './merkle.mjs';
import { batchLeaf } from './receipt.mjs';
import { fromB58, b58, equal } from './bytes.mjs';

/**
 * @param promise {receipt: Uint8Array (borsh), issueSlot: bigint, sig: Uint8Array(64)}
 * @returns {kind: 'included'|'omission'|'late'|'pending'|'invalid', detail, args?}
 */
export async function assess({ chain, store, promise, indexerState = null }) {
  const r = decodeReceipt(promise.receipt);
  const notary = b58(r.notary);
  const leaf = leafOf(promise.receipt);
  const programId = chain.program.toBytes();
  const domain = await chain.domain();
  if (!verifyPromise(programId, domain, r.notary, r.batch_seq, r.leaf_index, leaf, BigInt(promise.issueSlot), promise.sig)) return { kind: 'invalid', detail: 'the promise signature does not verify' };
  const n = await chain.notary(notary);
  if (!n) return { kind: 'invalid', detail: 'unknown notary' };
  const slot = BigInt(await chain.slot());
  const deadline = BigInt(promise.issueSlot) + BigInt(n.max_merge_slots);
  const base = { notary, seq: r.batch_seq, index: r.leaf_index, leaf, batchLog: n.batch_log, msg: promiseMsg(programId, domain, r.notary, r.batch_seq, r.leaf_index, leaf, BigInt(promise.issueSlot)) };
  if (r.batch_seq >= BigInt(n.next_seq)) return slot > deadline ? { kind: 'late', detail: `batch ${r.batch_seq} not on chain ${slot - deadline} slots after the deadline`, ...base } : { kind: 'pending', detail: `due by slot ${deadline}`, ...base };
  const ring = await chain.batchLog(n.batch_log);
  let e = ring?.entry(r.batch_seq);
  if (!e) {
    // FZ-10: the batch left the ring; show it through its folded epoch (batch facts from the indexer, checked against Epoch.root)
    const old = await oldBatch({ chain, notary, n, seq: r.batch_seq, indexerState });
    if (!old) return { kind: 'pending', detail: 'the batch left the ring and its epoch is not folded (or no indexer state was given)', ...base };
    Object.assign(base, { old: old.arg, epoch: old.epoch });
    e = { root: old.arg.root, size: old.arg.size, posted_slot: BigInt(old.arg.posted_slot) };
  }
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
  const common = { prover: prover.publicKey, recipient, notary: a.notary, batchLog: a.batchLog, promiseMsg: a.msg, promiseSig: promise.sig, seq: a.seq, index: a.index, leaf: a.leaf, issueSlot: BigInt(promise.issueSlot), old: a.old ?? null, epoch: a.epoch ?? null };
  if (a.kind === 'omission') return chain.send(chain.proveOmissionIxs({ ...common, other: a.other, proof: a.proof }), [prover]);
  if (a.kind === 'late') return chain.send(chain.proveLateIxs(common), [prover]);
  throw new Error(`nothing to prove: ${a.kind}`);
}
export { fromB58 };

/** {arg: OldBatch, epoch: Epoch address} for a batch out of the ring, or null */
export async function oldBatch({ chain, notary, n, seq, indexerState }) {
  if (!indexerState) return null;
  const E = BigInt(n.epoch_batches), k = BigInt(seq) / E;
  const ep = await chain.epoch(notary, k);
  if (!ep) return null;
  const first = BigInt(ep.first_seq);
  const leaves = [];
  let me = null;
  for (let s = first; s < first + BigInt(ep.count); s++) {
    const b = indexerState.batches?.[`${notary}/${s}`];
    if (!b) return null;
    const root = Uint8Array.from(Buffer.from(b.root, 'hex')), sh = Uint8Array.from(Buffer.from(b.signers_hash, 'hex'));
    leaves.push(batchLeaf(s, b.size, root, BigInt(b.slot), b.cosigns.length, sh));
    if (s === BigInt(seq)) me = { root, size: b.size, posted_slot: BigInt(b.slot), cosigns: b.cosigns.length, signers_hash: sh };
  }
  const at = Number(BigInt(seq) - first);
  const path = inclusionPath(leaves, at);
  if (!me || !verifyInclusion(leaves[at], at, leaves.length, path, Uint8Array.from(ep.root))) return null;
  return { arg: { ...me, path }, epoch: chain.epochPda(notary, k) };
}
