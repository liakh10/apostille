/* Reading a closed batch from the store and checking it (CONTRACT §7 checks C1–C6). The batcher runs the same checks
   before it posts (it never posts a batch a witness would refuse), the witness runs them before it cosigns, the log
   server runs them once per batch before it serves proofs. */
import { readU32, readU64, fromHex, fromB58, b58, hex, equal } from './bytes.mjs';
import { decodeReceipt, leafOf, verifyPromise, verifyHead, gradeOf } from './receipt.mjs';
import { allPaths } from './merkle.mjs';
import { batchPath } from './store.mjs';

export function parseHead(json) {
  const h = typeof json === 'string' || json instanceof Uint8Array ? JSON.parse(typeof json === 'string' ? json : Buffer.from(json).toString('utf8')) : json;
  if (h.v !== undefined && h.v !== 1) throw new Error(`head version ${h.v}`);
  return {
    v: 1, notary: fromB58(h.notary, 32), seq: BigInt(h.seq), size: Number(h.size), root: fromHex(h.root, 32),
    first_after_slot: BigInt(h.first_after_slot), last_after_slot: BigInt(h.last_after_slot), head_sig: fromHex(h.head_sig, 64),
  };
}
export const headJson = h => ({
  v: 1, notary: b58(h.notary), seq: h.seq.toString(), size: h.size, root: hex(h.root),
  first_after_slot: h.first_after_slot.toString(), last_after_slot: h.last_after_slot.toString(), head_sig: hex(h.head_sig),
});

export function splitReceipts(bytes) {
  const out = [];
  let o = 0;
  while (o < bytes.length) {
    if (o + 2 > bytes.length) throw new Error('receipts.bin truncated length');
    const n = bytes[o] | (bytes[o + 1] << 8);
    o += 2;
    if (o + n > bytes.length) throw new Error('receipts.bin truncated record');
    out.push(bytes.slice(o, o + n));
    o += n;
  }
  return out;
}
/** the gateway's ids.jsonl ({"id","index"} per line) → id strings by index */
export function parseIdsJsonl(bytes) {
  const out = [];
  for (const line of Buffer.from(bytes).toString('utf8').split('\n')) {
    if (!line.trim()) continue;
    try { const x = JSON.parse(line); if (Number.isInteger(x.index) && typeof x.id === 'string') out[x.index] = x.id; } catch { /* torn line */ }
  }
  return out;
}
const chunks = (b, w) => { const out = []; for (let o = 0; o + w <= b.length; o += w) out.push(b.slice(o, o + w)); return out; };

/** fetches the closed batch; null when head.json is not there yet */
export async function readBatch(store, notary, seq) {
  const nb = typeof notary === 'string' ? notary : b58(notary);
  const headBytes = await store.get(batchPath(nb, seq, 'head.json'));
  if (!headBytes) return null;
  const [leaves, receipts, promises, issue, ids, idsJsonl] = await Promise.all(['leaves.bin', 'receipts.bin', 'promises.bin', 'issue.bin', 'ids.bin', 'ids.jsonl'].map(f => store.get(batchPath(nb, seq, f))));
  return {
    head: parseHead(headBytes),
    leavesRaw: leaves, receiptsRaw: receipts, promisesRaw: promises, issueRaw: issue, idsRaw: ids, idsByIndex: idsJsonl ? parseIdsJsonl(idsJsonl) : null,
  };
}

/**
 * Checks a batch. `onchain` (optional) = the BatchLog entry {seq, root, size, slot}; `notaryInfo` (optional) =
 * {grade}. Returns {ok, problems, root, leaves, receipts, paths, ids}. Never throws on bad data: every defect is a problem.
 */
export function checkBatch({ programId, domain, notary, seq, batch, onchain = null, notaryInfo = null, maxLeaves = 4096, withPaths = false }) {
  const problems = [];
  const bad = (code, detail, index) => problems.push(index === undefined ? { code, detail } : { code, detail, index });
  const out = { ok: false, problems, root: null, leaves: [], receipts: [], paths: null, ids: [] };
  if (!batch) { bad('NO_HEAD', 'head.json missing'); return out; }
  const { head } = batch;
  const nk = typeof notary === 'string' ? fromB58(notary, 32) : notary;
  // C1 the head
  if (!equal(head.notary, nk)) bad('HEAD_NOTARY', 'head.json names another notary');
  if (head.seq !== BigInt(seq)) bad('HEAD_SEQ', `head.json says seq ${head.seq}`);
  if (!verifyHead(programId, domain, nk, head)) bad('HEAD_SIG', 'the head signature does not verify');
  if (!(head.size >= 1)) bad('EMPTY', 'a batch has at least one leaf');
  if (head.size > maxLeaves) bad('TOO_MANY', `size ${head.size} over max_leaves ${maxLeaves}`);
  if (onchain) {
    if (BigInt(onchain.seq) !== head.seq) bad('CHAIN_SEQ', 'on-chain seq differs');
    if (!equal(Uint8Array.from(onchain.root), head.root)) bad('CHAIN_ROOT', 'the signed head contradicts the on-chain root (equivocation evidence)');
    if (Number(onchain.size) !== head.size) bad('CHAIN_SIZE', 'the signed head contradicts the on-chain size');
  }
  if (!batch.receiptsRaw || !batch.promisesRaw || !batch.issueRaw) { bad('DATA_MISSING', 'receipts.bin, promises.bin or issue.bin is not published'); return out; }
  let receipts;
  try { receipts = splitReceipts(batch.receiptsRaw); } catch (e) { bad('RECEIPTS_FORMAT', e.message); return out; }
  const promises = chunks(batch.promisesRaw, 64);
  if (batch.promisesRaw.length % 64) bad('PROMISES_FORMAT', 'promises.bin is not a multiple of 64 bytes');
  const issue = chunks(batch.issueRaw, 8).map(b => readU64(b));
  if (batch.issueRaw.length % 8) bad('ISSUE_FORMAT', 'issue.bin is not a multiple of 8 bytes');
  if (receipts.length !== head.size || promises.length !== head.size || issue.length !== head.size) bad('SIZE', `head says ${head.size}, receipts ${receipts.length}, promises ${promises.length}, issue slots ${issue.length}`);
  out.issue = issue;
  const landing = onchain && onchain.slot !== undefined ? BigInt(onchain.slot) : null;
  const n = Math.min(receipts.length, head.size);
  const leaves = [];
  let minAfter = null, maxAfter = null;
  const grade = notaryInfo?.grade;
  for (let i = 0; i < n; i++) {
    const leaf = leafOf(receipts[i]);
    leaves.push(leaf);
    let r;
    try { r = decodeReceipt(receipts[i]); } catch (e) { bad('RECEIPT_DECODE', e.message, i); continue; }
    out.receipts.push(r);
    if (!equal(r.notary, nk)) bad('RECEIPT_NOTARY', 'receipt names another notary', i);
    if (r.batch_seq !== head.seq) bad('RECEIPT_SEQ', `receipt says seq ${r.batch_seq}`, i);
    if (r.leaf_index !== i) bad('RECEIPT_INDEX', `receipt says index ${r.leaf_index}`, i);
    if (!promises[i] || issue[i] === undefined || !verifyPromise(programId, domain, nk, head.seq, i, leaf, issue[i], promises[i])) bad('PROMISE_SIG', 'promise signature does not verify', i);
    else if (issue[i] < r.after_slot || (landing !== null && issue[i] > landing)) bad('ISSUE_RANGE', `issue slot ${issue[i]} outside [after ${r.after_slot}, landing ${landing ?? '-'}]`, i);
    if (grade !== undefined && grade !== null && gradeOf(r.flags) !== grade) bad('GRADE', `flags grade ${gradeOf(r.flags)}, notary grade ${grade}`, i);
    if (minAfter === null || r.after_slot < minAfter) minAfter = r.after_slot;
    if (maxAfter === null || r.after_slot > maxAfter) maxAfter = r.after_slot;
  }
  if (minAfter !== null && (minAfter !== head.first_after_slot || maxAfter !== head.last_after_slot)) bad('AFTER_RANGE', `receipts span ${minAfter}..${maxAfter}, head says ${head.first_after_slot}..${head.last_after_slot}`);
  if (onchain && onchain.slot !== undefined && maxAfter !== null && BigInt(onchain.slot) < maxAfter) bad('AFTER_FUTURE', 'a receipt is after the slot its batch landed in');
  if (batch.leavesRaw) {
    const given = chunks(batch.leavesRaw, 32);
    if (given.length !== leaves.length || given.some((g, i) => !equal(g, leaves[i]))) bad('LEAVES_MISMATCH', 'leaves.bin differs from the hashed receipts');
  }
  const t = allPaths(leaves);
  out.root = t.root;
  out.leaves = leaves;
  if (withPaths) out.paths = t.paths;
  if (!equal(t.root, head.root)) bad('ROOT', 'recomputed root differs from the head');
  if (batch.idsRaw) out.ids = chunks(batch.idsRaw, 16).map(b58);
  else if (batch.idsByIndex) out.ids = batch.idsByIndex;
  out.ok = problems.length === 0;
  return out;
}
export { readU32 };
