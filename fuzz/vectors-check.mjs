// The program's canonical vectors (program/test/vectors.json) recomputed with the fuzz model (fuzz/model/*, written from CONTRACT).
// Every byte string in the file must come out the same, and every signature in it must verify under the model's messages.
//   node fuzz/vectors-check.mjs [program/test/vectors.json]
import fs from 'node:fs';
import path from 'node:path';
import * as C from './model/codec.mjs';
import * as M from './model/merkle.mjs';
import { splitFee, DEFAULTS } from './model/state.mjs';
import { FUZZ } from './lib/targets.mjs';
import { sha256 } from './lib/rng.mjs';

const file = process.argv[2] || path.join(FUZZ, '../program/test/vectors.json');
const V = JSON.parse(fs.readFileSync(file, 'utf8'));
let n = 0; const bad = [];
const H = h => Buffer.from(h, 'hex');
const eq = (a, b, what) => { n++; const x = Buffer.isBuffer(a) ? a.toString('hex') : String(a), y = Buffer.isBuffer(b) ? b.toString('hex') : String(b); if (x !== y) bad.push(`${what}: vectors ${y.slice(0, 80)}, model ${x.slice(0, 80)}`); };
const ok = (c, what) => { n++; if (!c) bad.push(what); };
const B58 = '123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz';
const b58 = s => { let x = 0n; for (const ch of s) x = x * 58n + BigInt(B58.indexOf(ch)); const out = []; while (x > 0n) { out.unshift(Number(x & 255n)); x >>= 8n; } for (const ch of s) { if (ch !== '1') break; out.unshift(0); } return Buffer.from(out); };
const PID = H(V.program_id_hex);
eq(b58(V.program_id), PID, 'program id b58');
// CONTRACT §3 v2: the cluster domain (Config.domain = genesis hash); the vectors use mainnet-beta's
const DOM = H(V.domain.hex);
eq(b58(V.domain.genesis_b58), DOM, 'domain = genesis hash (b58 ↔ hex)'); eq(DOM, C.MAINNET_DOMAIN, 'domain = mainnet-beta genesis hash');

// tags, layout, flags
const tagMap = { leaf: 'LEAF', promise: 'PROMISE', head: 'HEAD', notary: 'NOTARY', tab: 'TAB', cosign: 'COSIGN', settle: 'SETTLE', batch: 'BATCH', reserve: 'RESERVE' };
const notes = [];
for (const [k, t] of Object.entries(V.tags)) {
  if (!tagMap[k]) { bad.push(`tag ${k} not in the model`); continue; }
  // FZ-16 (documentation): the program's vectors (and CONTRACT §0's table) still name APOSTILLE-TAB-1, while CONTRACT §8 (gateway half),
  // the gateway and the SDK sign tab tokens with APOSTILLE-TAB-2 ‖ program_id ‖ domain (A2-09). The program never reads a tab token.
  if (k === 'tab' && t.ascii === 'APOSTILLE-TAB-1' && C.TAG.TAB === 'APOSTILLE-TAB-2') { n++; notes.push('FZ-16 tab tag: vectors APOSTILLE-TAB-1, CONTRACT §8 / gateway / SDK APOSTILLE-TAB-2 (known, not counted)'); continue; }
  eq(Buffer.from(C.TAG[tagMap[k]]), H(t.hex), `tag ${k}`);
}
V.receipt_layout.forEach(([name, kind], i) => eq(C.LAYOUT[i]?.[0], name, `layout field ${i}`));
eq(C.MIN_SIZE, V.receipt_fixed_length, 'receipt fixed length');
eq(C.FLAG.RESERVED, V.flags.reserved_mask, 'reserved flag mask');
eq(C.FLAG.EXEMPT | C.FLAG.X402, V.flags.exempt | V.flags.x402, 'flags bit6/bit7');

// the batch: receipts → bytes → leaves → root → proofs; promises and heads with their signatures
const bt = V.batch, notary = H(bt.notary);
const fields = f => Object.fromEntries(C.LAYOUT.map(([k, kind]) => [k, kind === 'key' || kind === 'h32' ? H(f[k]) : kind === 'u64' ? BigInt(f[k]) : f[k]]));
const leaves = bt.receipts.map((r, i) => {
  const bytes = C.encodeReceipt(fields(r.fields));
  eq(bytes, H(r.bytes), `receipt ${i} (${r.label}) bytes`); eq(bytes.length, r.length, `receipt ${i} length`);
  eq(C.leafOfBytes(bytes), H(r.leaf), `receipt ${i} leaf`);
  const d = C.decodeReceipt(H(r.bytes)); eq(C.encodeReceipt(d), H(r.bytes), `receipt ${i} decode round trip`);
  return C.leafOfBytes(bytes);
});
eq(M.mth(leaves), H(bt.root), 'batch root'); eq(leaves.length, bt.size, 'batch size');
(bt.proofs || []).forEach((p, i) => { const path = (p.path || p.proof || p).map(H); const idx = p.leaf_index ?? p.index ?? i; ok(M.verifyInclusion(leaves[idx], idx, leaves.length, path, M.mth(leaves)), `proof ${idx} verifies`); eq(Buffer.concat(M.inclusionPath(idx, leaves)), Buffer.concat(path), `proof ${idx} = model path`); });
(bt.promises || []).forEach((p, i) => {
  const idx = p.leaf_index ?? p.index ?? i, issue = BigInt(p.issue_slot);
  const msg = C.promiseMsg(PID, DOM, notary, bt.seq, idx, leaves[idx], issue);
  eq(msg, H(p.msg), `promise ${idx} msg`); eq(msg.length, 167, 'promise length'); if (p.length !== undefined) eq(p.length, 167, 'promise length (vectors)');
  ok(C.verifySig(notary, msg, H(p.sig)), `promise ${idx} signature verifies under the model message`);
});
for (const k of ['head', 'conflicting_head']) {
  const h = bt[k]; if (!h) continue;
  const msg = C.headMsg(PID, DOM, notary, bt.seq, h.size, H(h.root), BigInt(h.first_after_slot), BigInt(h.last_after_slot));
  eq(msg, H(h.msg), `${k} msg`); eq(msg.length, 172, `${k} length`); ok(C.verifySig(notary, msg, H(h.sig)), `${k} signature verifies`);
}
if (bt.head) eq(bt.head.root, bt.root, 'head root = batch root');

// Merkle trees
for (const t of V.trees) {
  const L = t.leaves.map(H);
  eq(M.mth(L), H(t.root), `tree ${t.size} root`); eq(M.foldRoot(L), H(t.root), `tree ${t.size} streamed root`);
  t.proofs.forEach((p, i) => { eq(Buffer.concat(M.inclusionPath(i, L)), Buffer.concat(p.map(H)), `tree ${t.size} proof ${i}`); ok(M.verifyInclusion(L[i], i, t.size, p.map(H), H(t.root)), `tree ${t.size} proof ${i} verifies`); });
}

// epoch: BATCH-2 leaves with the signers_hash chain, the epoch root, positions and paths
const ep = V.epoch;
const bl = ep.batches.map(b => {
  const sh = C.signersHash(b.signers.map(H)); eq(sh, H(b.signers_hash), `epoch seq ${b.seq} signers_hash`);
  const l = C.batchLeaf(b.seq, b.size, H(b.root), b.posted_slot, b.cosigns, sh); eq(l, H(b.batch_leaf), `epoch seq ${b.seq} batch leaf`);
  eq(b.cosigns, b.signers.length, `epoch seq ${b.seq} cosigns = signers`);
  return l;
});
eq(M.mth(bl), H(ep.root), 'epoch root'); eq(ep.first_seq, ep.n * ep.epoch_batches, 'epoch first seq = n·E');
ep.batches.forEach((b, i) => { eq(b.seq - ep.first_seq, i, `epoch position of seq ${b.seq}`); ok(M.verifyInclusion(bl[i], i, bl.length, b.path.map(H), H(ep.root)), `epoch path of seq ${b.seq} verifies`); });

// cosign samples, report_data, model hash, fee splits, settle message
for (const s of V.cosign_samples) eq(C.sampleIndex(H(s.seed), H(s.root), H(s.witness), s.size), s.index, `sample ${s.witness.slice(0, 8)} size ${s.size}`);
eq(C.reportData(b58(V.notary_report_data.program_id), H(V.notary_report_data.notary)).subarray(0, 32), H(V.notary_report_data.report_data), 'report_data');
eq(sha256(Buffer.from(V.model_hash.model, 'utf8')), H(V.model_hash.sha256), 'model hash');
const split = Object.fromEntries(Object.entries(V.fee_split_bps).map(([k, v]) => [k, BigInt(v)]));
for (const [k, v] of Object.entries(DEFAULTS.split)) eq(v, split[k], `default split ${k}`);
for (const f of V.fee_splits) { const s = splitFee(BigInt(f.amount), split); for (const k of ['ops', 'witness', 'fidelity', 'treasury']) eq(s[k], f[k], `split ${f.amount} ${k}`); }
const st = V.settle;
const sm = C.settleMsg(PID, DOM, b58(st.tab_b58), st.generation, st.paid_calls, st.exempt_calls, st.tokens_in, st.tokens_out, H(st.meter_root));
eq(sm, H(st.msg), 'settle msg'); eq(sm.length, st.length, 'settle length'); eq(sm.length, 186, 'settle length 186');
if (st.sig) ok(C.verifySig(notary, sm, H(st.sig)), 'settle signature verifies (notary key)');
// A2-04 reservation (present once the program commits it)
if (V.reserve) {
  const rv = V.reserve, rm = C.reserveMsg(PID, DOM, b58(rv.tab_b58), rv.generation, rv.reserved);
  eq(rm, H(rv.msg), 'reserve msg'); eq(rm.length, 131, 'reserve length 131'); eq(rv.length, 131, 'reserve length (vectors)');
  if (rv.sig) ok(C.verifySig(notary, rm, H(rv.sig)), 'reserve signature verifies (notary key)');
} else notes.push('no reserve vector in this file (A2-04 allowance not committed)');
// the tab address and session key hash
eq(pdaLike(V.tab), true, 'tab vector present');
function pdaLike(t) { return !!(t && t.address_b58 && t.session_key_hash); }

// the stable external interface (CONTRACT §3, frozen at bb32e86): every field's name, offset and size = the model's layout from the CONTRACT text
if (V.interface) {
  const tsize = t => ({ u8: 1, bool: 1, u16: 2, u32: 4, u64: 8, pubkey: 32, '[u8;32]': 32, '[u32;16]': 64 })[t] ?? (/\[u8; ?32\]/.test(t) ? 32 : /\[u32; ?16\]/.test(t) ? 64 : null);
  for (const [k, L] of [['verify_result', C.VERIFY_RESULT_V2], ['notary_status', C.NOTARY_STATUS_V1]]) {
    const vi = V.interface[k]; if (!vi) { bad.push(`interface ${k} missing`); continue; }
    eq(vi.version, L.version, `interface ${k} version`); eq(vi.length, L.length, `interface ${k} length`);
    eq(vi.fields.length, L.fields.length, `interface ${k} field count`);
    L.fields.forEach(([name, type, at], i) => { const f = vi.fields[i] || {}; eq(f.name, name, `interface ${k} field ${i} name`); eq(f.offset, at, `interface ${k} ${name} offset`); eq(f.size ?? tsize(f.type), C.IFACE_SIZE[type], `interface ${k} ${name} size`); });
    const last = L.fields.at(-1); eq(last[2] + C.IFACE_SIZE[last[1]], L.length, `interface ${k} ends at its length`);
  }
} else notes.push('no interface section in this file');
console.log(`program vectors vs fuzz model · ${path.relative(process.cwd(), file)} · contract ${V.contract_version ?? '?'} · ${n} comparisons · mismatches ${bad.length}`);
notes.forEach(l => console.log('note ' + l));
bad.slice(0, 30).forEach(l => console.log('MISMATCH ' + l));
process.exit(bad.length ? 1 : 0);
