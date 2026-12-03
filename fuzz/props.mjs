// Apostille property fuzz: 50k+ seeded cases over the receipt/promise/head encoders, the RFC 9162 Merkle code (inclusion, consistency,
// epochs), the fault proofs, the money state machine and the gateway canonicalisation, each checked against the model written from
// CONTRACT (fuzz/model/*) and, where loaded, differentially against the gateway and SDK implementations (fuzz/lib/targets.mjs).
// Invariant ids are those of fuzz/INVARIANTS.md.
//   node fuzz/props.mjs                    SEED=1, the full plan  → fuzz/results/props-<seed>.json
//   SEED=7 SCALE=0.1 node fuzz/props.mjs   a tenth of the plan
//   SEED=7 ONLY=merkle:1234 node fuzz/props.mjs   replay one case (or ONLY=merkle for a suite)
import fs from 'node:fs';
import path from 'node:path';
import { rng, sha256 } from './lib/rng.mjs';
import * as G from './lib/gen.mjs';
import * as C from './model/codec.mjs';
import * as M from './model/merkle.mjs';
import * as K from './model/canon.mjs';
import { World, splitFee, epochLeafOf, DEFAULTS } from './model/state.mjs';
import { Life } from './model/life.mjs';
import { loadTargets, FUZZ } from './lib/targets.mjs';

const SEED = process.env.SEED || '1';
const SCALE = Number(process.env.SCALE || 1);
const [ONLY_SUITE, ONLY_CASE] = (process.env.ONLY || '').split(':');
const PLAN = { static: 1, codec: 10000, merkle: 8000, consistency: 2500, epoch: 1200, faults: 6000, walk: 5000, life: 5000, token: 800, canon: 10000, stream: 7000 };
const T = await loadTargets();
const out = { seed: SEED, scale: SCALE, started: new Date().toISOString(), plan: {}, cases: 0, checks: 0, byInv: {}, failures: [], observations: {}, targets: { prog: !!T.prog, gateway: !!T.gateway, sdk: !!T.sdk, log: !!T.log, notes: T.notes } };
let cur = '';
function check(inv, cond, what) {
  out.checks++; const b = (out.byInv[inv] ||= { checks: 0, failed: 0 }); b.checks++;
  if (!cond) { b.failed++; if (b.failed <= 5 && out.failures.length < 1000) out.failures.push({ case: cur, inv, what: String(typeof what === 'function' ? what() : what ?? '').slice(0, 500) }); }
  return !!cond;
}
const observe = (k, v = 1) => { out.observations[k] = (out.observations[k] || 0) + v; };
const throws = f => { try { f(); return false; } catch { return true; } };
const athrows = async f => { try { await f(); return false; } catch { return true; } };
const hex = b => Buffer.from(b).toString('hex');
const PID = sha256(Buffer.from('apostille-fuzz-program-id'));
const DOM = C.MAINNET_DOMAIN;   // CONTRACT §3 v2: Config.domain (vectors use mainnet-beta's genesis hash)

/* ------------------------------------------------------------------ static checks (one case) */
async function sStatic() {
  // K7 domain tags: no tag is a prefix of another, and every signed message is too short to parse as a Solana transaction message
  const tags = Object.values(C.TAG);
  for (const a of tags) for (const b of tags) if (a !== b) check('K7 tag prefix-free', !b.startsWith(a), `${a} prefixes ${b}`);
  const minTx = buf => { // legacy or v0 message: header(3) [+ version byte] + compact-u16 n + 32·n keys + 32 blockhash + compact-u16
    let o = buf[0] & 0x80 ? 1 : 0; o += 3; let n = buf[o] & 0x7f; if (buf[o] & 0x80) n |= (buf[o + 1] & 0x7f) << 7; return o + 1 + 32 * n + 32 + 1; };
  const z = Buffer.alloc(32);
  const msgs = { promise: C.promiseMsg(PID, DOM, PID, 1n, 1, z, 1n), head: C.headMsg(PID, DOM, PID, 1n, 1, z, 1n, 2n), settle: C.settleMsg(PID, DOM, z, 1n, 1n, 1n, 1n, 1n, z),
    reserve: C.reserveMsg(PID, DOM, z, 1n, 1n), tab: C.tabMsg(PID, DOM, z, z, 1n) };
  check('K9 fixed lengths 167/172/186/131 (v2 with the domain)', msgs.promise.length === 167 && msgs.head.length === 172 && msgs.settle.length === 186 && msgs.reserve.length === 131,
    Object.entries(msgs).map(([k, m]) => `${k} ${m.length}`).join(' '));
  for (const [k, m] of Object.entries(msgs)) check('K8 signed message never a transaction message', m.length < minTx(m), `${k} ${m.length} ≥ ${minTx(m)}`);
  check('K2 fixed size', C.MIN_SIZE === 277, `fixed part ${C.MIN_SIZE}`);
  check('M1 empty root', M.mth([]).equals(sha256(Buffer.alloc(0))));
}

/* ------------------------------------------------------------------ codec */
function mutateField(R, r, name, kind) {
  const r2 = { ...r };
  if (kind === 'str') { const s = String(r[name]); r2[name] = s.length && R.bool() ? s.slice(0, -1) : (Buffer.byteLength(s) < 64 ? s + 'x' : 'y' + s.slice(1)); }
  else if (kind === 'key' || kind === 'h32') { const b = Buffer.from(r[name]); b[R.int(32)] ^= 1 << R.int(8); r2[name] = b; }
  else { const w = C.FIXED[kind], max = (1n << BigInt(8 * w)) - 1n; let v = BigInt(r[name]) ^ (1n << BigInt(R.int(8 * w))); if (v > max) v = 0n; r2[name] = typeof r[name] === 'bigint' ? v : Number(v); }
  return r2;
}
const toSdk = (sdk, r) => ({ ...r, notary: sdk.encodeBase58(r.notary), tab: sdk.encodeBase58(r.tab), batch_seq: String(r.batch_seq), after_slot: String(r.after_slot), t_start_ms: String(r.t_start_ms), t_end_ms: String(r.t_end_ms),
  ...Object.fromEntries(['request_commit', 'response_commit', 'provider_request_id_hash', 'tls_spki_hash', 'after_blockhash'].map(k => [k, hex(r[k])])) });
function sameReceipt(a, b) { return C.LAYOUT.every(([n, k]) => (k === 'key' || k === 'h32') ? Buffer.from(a[n]).equals(Buffer.from(b[n])) : String(a[n]) === String(b[n])); }

async function sCodec(R) {
  const r = G.receipt(R);
  const bytes = C.encodeReceipt(r);
  check('K2 size', bytes.length === C.receiptSize(r) && bytes.length >= C.MIN_SIZE && bytes.length <= C.MIN_SIZE + 128, bytes.length);
  const d = C.decodeReceipt(bytes);
  check('K1 round trip', sameReceipt(d, r) && C.encodeReceipt(d).equals(bytes));
  const leaf = C.leaf(r);
  const [name, kind] = R.pick(C.LAYOUT);
  const r2 = mutateField(R, r, name, kind);
  if (!sameReceipt(r, r2)) check('K3 every field is committed', !C.leaf(r2).equals(leaf), name);
  // K5 the string boundary is committed: moving bytes between the two model strings changes the encoding
  const a = String(r.model_requested), cps = [...a];
  if (cps.length && Buffer.byteLength(String(r.model_reported)) + Buffer.byteLength(cps[cps.length - 1]) <= 64) {
    const r3 = { ...r, model_requested: cps.slice(0, -1).join(''), model_reported: cps[cps.length - 1] + r.model_reported };
    check('K5 string boundary', !C.encodeReceipt(r3).equals(bytes));
  }
  // K4 the decoder is strict
  check('K4 truncation refused', throws(() => C.decodeReceipt(bytes.subarray(0, R.int(bytes.length)))));
  check('K4 trailing bytes refused', throws(() => C.decodeReceipt(Buffer.concat([bytes, R.bytes(R.range(1, 3))]))));
  const off = 1 + 32 + 8 + 4 + 2 + 2; // first string prefix
  const bad = Buffer.from(bytes); bad[off] = R.range(65, 255);
  check('K4 string > 64 refused', throws(() => C.decodeReceipt(bad)));
  if (bytes[off] > 0) { const u = Buffer.from(bytes); u[off + 1] = R.pick([0x80, 0xbf, 0xc0, 0xff, 0xfe]); check('K4 invalid UTF-8 refused', throws(() => C.decodeReceipt(u))); }
  // K6 the encoder refuses what it cannot represent instead of truncating
  check('K6 65-byte string refused', throws(() => C.encodeReceipt({ ...r, model_reported: 'x'.repeat(65) })));
  check('K6 u32 overflow refused', throws(() => C.encodeReceipt({ ...r, usage_in: 2 ** 32 })));
  check('K6 u64 overflow refused', throws(() => C.encodeReceipt({ ...r, after_slot: 1n << 64n })));
  check('K6 31-byte key refused', throws(() => C.encodeReceipt({ ...r, notary: R.bytes(31) })));
  // promise/head/settle messages (CONTRACT §3): fixed lengths, injective in their fields
  const seq = R.edgeU64(), idx = R.edgeU32(), iss = R.edgeU64(), dom = R.bool(0.5) ? DOM : R.bytes(32), dom2 = R.bytes(32);
  const pm = C.promiseMsg(PID, dom, r.notary, seq, idx, leaf, iss);
  check('K9 promise length', pm.length === 167);
  check('K9 promise binds program, domain, notary, seq, index, issue slot', !pm.equals(C.promiseMsg(R.bytes(32), dom, r.notary, seq, idx, leaf, iss)) && !pm.equals(C.promiseMsg(PID, dom2, r.notary, seq, idx, leaf, iss))
    && !pm.equals(C.promiseMsg(PID, dom, R.bytes(32), seq, idx, leaf, iss))
    && !pm.equals(C.promiseMsg(PID, dom, r.notary, seq ^ 1n, idx, leaf, iss)) && !pm.equals(C.promiseMsg(PID, dom, r.notary, seq, (idx ^ 1) >>> 0, leaf, iss)) && !pm.equals(C.promiseMsg(PID, dom, r.notary, seq, idx, leaf, iss ^ 1n)));
  const size = R.range(1, 4096), root = R.bytes(32), fa = R.edgeU64(), la = R.edgeU64();
  const hm = C.headMsg(PID, dom, r.notary, seq, size, root, fa, la);
  check('K9 head length', hm.length === 172);
  check('K9 head binds the domain (A2-09)', !hm.equals(C.headMsg(PID, dom2, r.notary, seq, size, root, fa, la)));
  const tab = R.bytes(32), gen = R.edgeU64(), paid = R.edgeU64(), ex = R.edgeU64(), ti = R.edgeU64(), to = R.edgeU64(), mr = R.bytes(32);
  const sm = C.settleMsg(PID, dom, tab, gen, paid, ex, ti, to, mr);
  check('K9 settle length and domain', sm.length === 186 && !sm.equals(C.settleMsg(PID, dom2, tab, gen, paid, ex, ti, to, mr)));
  const resv = R.edgeU64(), rm = C.reserveMsg(PID, dom, tab, gen, resv);
  check('K9 reserve binds program, domain, tab, generation, amount (A2-04)', rm.length === 131 && !rm.equals(C.reserveMsg(PID, dom2, tab, gen, resv)) && !rm.equals(C.reserveMsg(R.bytes(32), dom, tab, gen, resv))
    && !rm.equals(C.reserveMsg(PID, dom, R.bytes(32), gen, resv)) && !rm.equals(C.reserveMsg(PID, dom, tab, gen ^ 1n, resv)) && !rm.equals(C.reserveMsg(PID, dom, tab, gen, resv ^ 1n)));
  // K7/K8 across messages: no two message kinds can be confused (distinct tags and lengths)
  check('K7 a reserve message never equals a settle prefix', !sm.subarray(0, 131).equals(rm));
  const signers = Array.from({ length: R.int(8) }, () => R.bytes(32)), sh = C.signersHash(signers), bslot = R.edgeU64();
  const bleaf = C.batchLeaf(seq, size, root, bslot, signers.length, sh);
  if (signers.length > 1) check('K10 signers_hash binds the cosign order', !C.signersHash([...signers].reverse()).equals(sh) || signers[0].equals(signers[signers.length - 1]));
  const ws = R.bytes(32), sz = R.range(1, 5000), seedS = R.bytes(32);

  // differential: the program's own JS (program/lib/bytes.mjs, the vectors' writer)
  if (T.prog) {
    const P = T.prog; let pb;
    try { pb = Buffer.from(P.encodeReceipt(r)); } catch { pb = null; }
    if (pb) check('D1 program-js encode = model', pb.equals(bytes)); else observe('program-js encodeReceipt refused a model receipt (input shape)');
    check('D1 program-js leaf = model', Buffer.from(P.leafHash(bytes)).equals(leaf));
    check('D1 program-js promise = model', Buffer.from(P.promiseMsg(PID, dom, r.notary, seq, idx, leaf, iss)).equals(pm));
    check('D1 program-js head = model', Buffer.from(P.headMsg(PID, dom, r.notary, seq, size, root, fa, la)).equals(hm));
    check('D1 program-js settle = model', Buffer.from(P.settleMsg(PID, dom, tab, gen, paid, ex, ti, to, mr)).equals(sm));
    if (P.reserveMsg) check('D1 program-js reserve = model (A2-04)', Buffer.from(P.reserveMsg(PID, dom, tab, gen, resv)).equals(rm)); else observe('program-js has no reserveMsg (allowance not committed)');
    check('D1 program-js signers_hash and batch leaf = model', Buffer.from(P.signersHash(signers)).equals(sh) && Buffer.from(P.batchLeaf(seq, size, root, bslot, signers.length, sh)).equals(bleaf));
    check('D1 program-js sample = model (COSIGN-2)', P.sampleIndex(seedS, root, ws, sz) === C.sampleIndex(seedS, root, ws, sz));
    check('D1 program-js report_data = model', Buffer.from(P.notaryReportData(PID, r.notary)).equals(C.reportData(PID, r.notary).subarray(0, 32)));
    let pd; try { pd = Buffer.from(P.encodeReceipt(P.decodeReceipt(bytes))); } catch { pd = null; }
    check('D2 program-js decode/encode round trip', pd && pd.equals(bytes), () => `model strings ${JSON.stringify([r.model_requested, r.model_reported]).slice(0, 120)}`);
    const fl = Buffer.from(bytes); fl.writeUInt16LE((r.flags & 0xff) | 0x100, bytes.length - 2);
    check('D2 program-js decode refuses reserved flags', throws(() => P.decodeReceipt(fl)));
  }
  // differential: gateway
  if (T.gateway) {
    const g = T.gateway.receipt;
    let gb; try { gb = g.encodeReceipt(r); } catch (e) { gb = null; }
    check('D1 gateway encode = model', gb && Buffer.from(gb).equals(bytes), () => gb ? `${hex(gb).slice(0, 80)}… vs ${hex(bytes).slice(0, 80)}…` : 'gateway threw');
    check('D1 gateway leaf = model', Buffer.from(g.leafOf(bytes)).equals(leaf));
    check('D1 gateway promise = model', Buffer.from(g.promiseMessage({ programId: PID, domain: dom, notary: r.notary, seq, index: idx, leaf, issueSlot: iss })).equals(pm));
    check('D1 gateway head = model', Buffer.from(g.headMessage({ programId: PID, domain: dom, notary: r.notary, seq, size, root, firstAfterSlot: fa, lastAfterSlot: la })).equals(hm));
    if (g.settleMessage) check('D1 gateway settle = model', Buffer.from(g.settleMessage({ programId: PID, domain: dom, tab, generation: gen, paid, exempt: ex, tokensIn: ti, tokensOut: to, meterRoot: mr })).equals(sm));
    const fl = Buffer.from(bytes); const fo = bytes.length - 2; fl.writeUInt16LE((r.flags & 0xff) | (R.int(255) + 1) << 8, fo);
    check('D2 gateway decode refuses reserved flags', throws(() => g.decodeReceipt(fl)));
    const g3 = Buffer.from(bytes); g3.writeUInt16LE((r.flags & ~C.FLAG.GRADE_MASK) | (3 << 3), fo);
    check('D2 gateway decode refuses grade 3', throws(() => g.decodeReceipt(g3)));
    let gd; try { gd = Buffer.from(g.encodeReceipt(g.decodeReceipt(bytes))); } catch { gd = null; }
    check('D2 gateway decode/encode round trip', gd && gd.equals(bytes), () => `model strings ${JSON.stringify([r.model_requested, r.model_reported]).slice(0, 120)}`);
    check('D2 gateway decode refuses truncation', throws(() => g.decodeReceipt(bytes.subarray(0, R.int(bytes.length)))));
    check('D2 gateway decode refuses trailing bytes', throws(() => g.decodeReceipt(Buffer.concat([bytes, Buffer.from([0])]))));
    check('D2 gateway decode refuses string > 64', throws(() => g.decodeReceipt(bad)));
  }
  if (T.log) {
    const L = T.log.receipt; let lb;
    try { lb = Buffer.from(L.encodeReceipt(r)); } catch { lb = null; }
    check('D1 log encode = model', lb && lb.equals(bytes));
    check('D1 log leaf = model', Buffer.from(L.leafOf(bytes)).equals(leaf));
    check('D1 log promise = model', Buffer.from(L.promiseMsg(PID, dom, r.notary, seq, idx, leaf, iss)).equals(pm));
    check('D1 log head = model', Buffer.from(L.headMsg(PID, dom, r.notary, { seq, size, root, first_after_slot: fa, last_after_slot: la })).equals(hm));
    if (L.settleMsg) check('D1 log settle = model', Buffer.from(L.settleMsg({ programId: PID, domain: dom, tab, generation: gen, paid, exempt: ex, tokensIn: ti, tokensOut: to, meterRoot: mr })).equals(sm));
    check('D1 log report_data = model', Buffer.from(L.reportData(PID, r.notary)).subarray(0, 32).equals(C.reportData(PID, r.notary).subarray(0, 32)));
    let ls = null; try { ls = L.sampleIndex.length >= 4 ? L.sampleIndex(seedS, root, ws, sz) : L.sampleIndex(root, ws, sz); } catch { ls = null; }
    check('D1 log sample index = model (COSIGN-2)', ls === C.sampleIndex(seedS, root, ws, sz));
    check('D1 log signers_hash and batch leaf = model', Buffer.from(L.signersHash(signers)).equals(sh) && Buffer.from(L.batchLeaf(seq, size, root, bslot, signers.length, sh)).equals(bleaf));
    let ld; try { ld = Buffer.from(L.encodeReceipt(L.decodeReceipt(bytes))); } catch { ld = null; }
    check('D2 log decode/encode round trip', ld && ld.equals(bytes), () => `model strings ${JSON.stringify([r.model_requested, r.model_reported]).slice(0, 120)}`);
    check('D2 log decode refuses trailing bytes', throws(() => L.decodeReceipt(Buffer.concat([bytes, Buffer.from([0])]))));
    check('D2 log decode refuses string > 64', throws(() => L.decodeReceipt(bad)));
    if (!throws(() => L.encodeReceipt({ ...r, usage_in: 2 ** 32 }))) observe('log encodeReceipt wraps a u32 overflow instead of refusing (K6)');
    const fl = Buffer.from(bytes); fl.writeUInt16LE((r.flags & 0xff) | 0x100, bytes.length - 2);
    check('D2 log decode refuses reserved flags', throws(() => L.decodeReceipt(fl)));
  }
  if (T.sdk) {
    const s = T.sdk; let sb;
    try { sb = Buffer.from(s.encodeReceipt(toSdk(s, r))); } catch (e) { sb = null; observe('sdk encode threw: ' + e.message.slice(0, 60)); }
    check('D1 sdk encode = model', sb && sb.equals(bytes));
    check('D1 sdk leaf = model', Buffer.from(await s.leafOf(bytes)).equals(leaf));
    check('D1 sdk promise = model', Buffer.from(s.promiseMessage(PID, dom, r.notary, seq, idx, leaf, iss)).equals(pm));
    check('D1 sdk head = model', Buffer.from(s.headMessage(PID, dom, r.notary, seq, size, root, fa, la)).equals(hm));
    if (s.settleMessage) check('D1 sdk settle = model', Buffer.from(s.settleMessage(PID, dom, tab, gen, paid, ex, ti, to, mr)).equals(sm));
    if (s.batchLeaf) { const sl = Buffer.from(await (s.batchLeaf.length >= 6 ? s.batchLeaf(seq, size, root, bslot, signers.length, sh) : s.batchLeaf(seq, size, root, bslot, signers.length))); check('D1 sdk batch leaf = CONTRACT BATCH-2', sl.equals(bleaf)); }
    let sd; try { sd = s.decodeReceipt(bytes); } catch { sd = null; }
    check('D2 sdk decode/encode round trip', sd && Buffer.from(s.encodeReceipt(sd)).equals(bytes), () => `model strings ${JSON.stringify([r.model_requested, r.model_reported]).slice(0, 120)}`);
    const fl = Buffer.from(bytes); fl.writeUInt16LE((r.flags & 0xff) | 0x100, bytes.length - 2);
    if (!throws(() => s.decodeReceipt(fl))) observe('sdk decodeReceipt accepts reserved flag bits (program refuses)');
    check('D2 sdk decode refuses trailing bytes', throws(() => s.decodeReceipt(Buffer.concat([bytes, Buffer.from([0])]))));
  }
}

/* ------------------------------------------------------------------ merkle */
async function sMerkle(R) {
  const n = R.size(300);
  const pool = Array.from({ length: R.range(1, 8) }, () => G.leafLike(R)); // duplicates on purpose
  const leaves = Array.from({ length: n }, () => R.bool(0.2) ? R.pick(pool) : G.leafLike(R));
  const root = M.mth(leaves);
  check('M1 recursive root = streamed root', root.equals(M.foldRoot(leaves)));
  if (T.gateway) check('D3 gateway root = model', Buffer.from(T.gateway.merkle.root(leaves)).equals(root));
  if (T.sdk && n) check('D3 sdk root = model', Buffer.from(await T.sdk.merkleRoot(leaves)).equals(root));
  if (T.log && n) check('D3 log root = model', Buffer.from(T.log.merkle.root(leaves)).equals(root));
  if (T.prog && n) check('D3 program-js root = model', Buffer.from(T.prog.merkleRoot(leaves)).equals(root));
  if (!n) { check('M5 nothing verifies in an empty tree', !M.verifyInclusion(G.leafLike(R), 0, 0, [], root)); return; }
  for (let t = 0; t < 3; t++) {
    const i = R.bool(0.3) ? R.pick([0, n - 1, Math.floor(n / 2)]) : R.int(n);
    const p = M.inclusionPath(i, leaves);
    check('M2 inclusion verifies', M.verifyInclusion(leaves[i], i, n, p, root), `n ${n} i ${i}`);
    check('M2 path length', n === 1 ? p.length === 0 : p.length >= 1 && p.length <= Math.ceil(Math.log2(n)), `n ${n} len ${p.length}`);
    if (T.gateway) {
      const gp = T.gateway.merkle.proof(leaves, i);
      check('D3 gateway path = model', gp.length === p.length && gp.every((x, k) => Buffer.from(x).equals(p[k])));
      check('D3 gateway verifies', T.gateway.merkle.verifyProof(leaves[i], i, n, p, root));
    }
    if (T.prog) {
      const pp = T.prog.inclusionProof(i, leaves);
      check('D3 program-js path = model', pp.length === p.length && pp.every((x, k) => Buffer.from(x).equals(p[k])));
      const pr = T.prog.rootFromProof(i, n, leaves[i], p); check('D3 program-js verifies', pr && Buffer.from(pr).equals(root));
    }
    if (T.log) {
      const lp = T.log.merkle.inclusionPath(leaves, i);
      check('D3 log path = model', lp.length === p.length && lp.every((x, k) => Buffer.from(x).equals(p[k])));
      check('D3 log verifies', T.log.merkle.verifyInclusion(leaves[i], i, n, p, root));
    }
    if (T.sdk) {
      const sp = await T.sdk.inclusionPath(i, leaves);
      check('D3 sdk path = model', sp.length === p.length && sp.every((x, k) => Buffer.from(x).equals(p[k])));
      check('D3 sdk verifies', await T.sdk.verifyInclusion({ leafHash: leaves[i], index: i, treeSize: n, path: p, rootHash: root }));
    }
    // M3 mutations: every one must fail in every implementation
    const muts = [];
    if (p.length) { const q = p.map(x => Buffer.from(x)); const k = R.int(q.length); q[k][R.int(32)] ^= 1 << R.int(8); muts.push(['bit flip', leaves[i], i, n, q]); }
    muts.push(['extra element', leaves[i], i, n, [...p, G.leafLike(R)]]);
    if (p.length) muts.push(['dropped element', leaves[i], i, n, p.slice(0, -1)]);
    if (p.length > 1 && !p[0].equals(p[1])) muts.push(['swapped elements', leaves[i], i, n, [p[1], p[0], ...p.slice(2)]]);
    muts.push(['index = size', leaves[i], n, n, p]);
    muts.push(['index 2^32 + i', leaves[i], i + 2 ** 32, n, p]);
    muts.push(['negative index', leaves[i], -1, n, p]);
    muts.push(['other leaf', G.leafLike(R), i, n, p]);
    const j = R.int(n); if (!leaves[j].equals(leaves[i])) muts.push(['other index', leaves[i], j, n, p]);
    // an interior node presented as a leaf (RFC 6962 second preimage): only possible if the verifier takes a hash, not receipt bytes
    if (n >= 4 && i < 2) { const k = 1 << Math.floor(Math.log2(n - 1)); if (k >= 2) muts.push(['interior node as leaf', M.node(leaves[0], leaves[1]), 0, n, p.slice(1)]); }
    for (const [what, l, ii, nn, pp] of muts) {
      const mv = M.verifyInclusion(l, ii, nn, pp, root);
      if (what === 'interior node as leaf') { if (mv) observe('M7 interior node verifies at a shifted (index, size) — verify must hash receipt bytes, never take a leaf hash'); continue; }
      check('M3 mutation refused: ' + what, !mv, `n ${n} i ${i}`);
      if (T.gateway) check('D3 gateway refuses: ' + what, !T.gateway.merkle.verifyProof(l, ii, nn, pp, root), `n ${n} i ${i}`);
      if (T.log) check('D3 log refuses: ' + what, !T.log.merkle.verifyInclusion(l, ii, nn, pp, root), `n ${n} i ${i}`);
      if (T.prog) { let pr = null; try { pr = T.prog.rootFromProof(ii, nn, l, pp); } catch { pr = null; } check('D3 program-js refuses: ' + what, !(pr && Buffer.from(pr).equals(root)), `n ${n} i ${i}`); }
      if (T.sdk) check('D3 sdk refuses: ' + what, !(await T.sdk.verifyInclusion({ leafHash: l, index: ii, treeSize: nn, path: pp, rootHash: root }).catch(() => false)), `n ${n} i ${i}`);
    }
    // M4 size is not bound by the root: a proof for (i, n) can verify for another size. Verifiers must take size from the chain.
    for (const n2 of [n + 1, n - 1, n * 2]) if (n2 > i && n2 !== n && M.verifyInclusion(leaves[i], i, n2, p, root)) observe('M4 proof verifies under a different size (size must come from BatchLog)');
  }
}

async function sConsistency(R) {
  const n = R.range(1, 200), m = R.range(1, n);
  const leaves = Array.from({ length: n }, () => G.leafLike(R));
  const r1 = M.mth(leaves.slice(0, m)), r2 = M.mth(leaves);
  const p = M.consistencyProof(m, leaves);
  check('M6 consistency verifies', M.verifyConsistency(m, n, r1, r2, p), `m ${m} n ${n}`);
  if (T.log) {
    const lp = T.log.merkle.consistencyProof(leaves, m);
    check('D3 log consistency proof = model', lp.length === p.length && lp.every((x, k) => Buffer.from(x).equals(p[k])));
    check('D3 log consistency verifies', T.log.merkle.verifyConsistency(m, n, r1, r2, p));
  }
  if (T.sdk) {
    const sp = await T.sdk.consistencyProof(m, leaves);
    check('D3 sdk consistency proof = model', sp.length === p.length && sp.every((x, k) => Buffer.from(x).equals(p[k])));
    check('D3 sdk consistency verifies', await T.sdk.verifyConsistency({ size1: m, size2: n, root1: r1, root2: r2, proof: p }));
  }
  const bad = [];
  if (p.length) { const q = p.map(x => Buffer.from(x)); q[R.int(q.length)][R.int(32)] ^= 1; bad.push(['bit flip', m, n, r1, r2, q]); }
  bad.push(['other old root', m, n, G.leafLike(R), r2, p]);
  bad.push(['other new root', m, n, r1, G.leafLike(R), p]);
  if (m < n) bad.push(['extra element', m, n, r1, r2, [...p, G.leafLike(R)]]);
  if (m > 1 && m < n) bad.push(['wrong old size', m - 1, n, r1, r2, p]);
  for (const [what, a, b, x, y, q] of bad) {
    check('M6 consistency mutation refused: ' + what, !M.verifyConsistency(a, b, x, y, q), `m ${m} n ${n}`);
    if (T.log) check('D3 log consistency refuses: ' + what, !T.log.merkle.verifyConsistency(a, b, x, y, q), `m ${m} n ${n}`);
    if (T.sdk) check('D3 sdk consistency refuses: ' + what, !(await T.sdk.verifyConsistency({ size1: a, size2: b, root1: x, root2: y, proof: q }).catch(() => false)), `m ${m} n ${n}`);
  }
}

/* ------------------------------------------------------------------ a notary world: batches of real receipts */
function notaryWorld(R, params = {}) {
  const W = new World(PID, { epochBatches: R.range(2, 6), ring: 0, cring: R.range(2, 10), cosignWindow: 40, batchSlots: 10, maxMergeSlots: 60, ...params });
  if (!params.ring) W.p.ring = W.p.epochBatches * 2 + R.range(0, 3);
  const kp = C.keypair(R.bytes(32));
  W.addNotary(kp.pub, R.pick([0, 1, 2]), R.pick([0n, 1_000_000n, R.big(0n, 5_000_000_000n)]));
  const witnesses = Array.from({ length: 5 }, () => R.bytes(32));
  for (const w of witnesses) W.registerWitness(w, R.pick([0n, 10_000_000n, R.big(0n, 1_000_000_000n)]));
  return { W, kp, witnesses, batches: [] };
}
const gradeOk = (R, W, kp) => (R.int(8) & ~C.FLAG.GRADE_MASK) | (Math.min(R.int(3), W.notary(kp.pub).grade) << C.FLAG.GRADE_SHIFT);
/** post one batch of real receipts, each with a signed promise; options: omit (promise a leaf, publish another at its index),
 *  truncate (post a size ≤ a promised index) */
function postBatch(R, ctx, o = {}) {
  const { W, kp } = ctx; const n = W.notary(kp.pub); const seq = n.nextSeq;
  const size = o.size ?? R.range(1, 12);
  const afterBase = Math.max(0, W.slot - 50);
  const receipts = Array.from({ length: size }, (_, i) => ({ ...G.receipt(R, { notary: kp.pub, seq, index: i, afterSlot: BigInt(afterBase + R.int(40)) }), flags: gradeOk(R, W, kp) }));
  const leaves = receipts.map(C.leaf);
  const promises = leaves.map((l, i) => { const issueSlot = BigInt(W.slot - R.int(10)); return { seq, index: i, leaf: l, issueSlot, sig: C.sign(kp, C.promiseMsg(PID, W.domain, kp.pub, seq, i, l, issueSlot)) }; });
  const published = [...leaves];
  if (o.omit != null) published[o.omit] = G.leafLike(R);
  const postedSize = o.truncate != null ? o.truncate : size;
  const tree = published.slice(0, postedSize);
  const root = M.mth(tree);
  const fa = receipts.reduce((a, r) => (r.after_slot < a ? r.after_slot : a), receipts[0].after_slot);
  const la = receipts.reduce((a, r) => (r.after_slot > a ? r.after_slot : a), 0n);
  const res = W.postBatch(kp.pub, { seq, root, size: postedSize, firstAfter: Number(fa), lastAfter: Number(la) });
  const b = { seq, receipts, leaves, promises, tree, root, size: postedSize, fa, la, ok: res.ok, err: res.err };
  if (res.ok) ctx.batches.push(b);
  return b;
}
function cosignAll(R, ctx, b, count) {
  b.cosigners = b.cosigners || [];
  for (const w of R.shuffle(ctx.witnesses).slice(0, count)) {
    b.cosigners.push(hex(w));
    const on = ctx.W.notary(ctx.kp.pub).batches.get(b.seq);
    const idx = C.sampleIndex(on.seed ?? C.fakeSlotHash(on.slot + ctx.W.p.cosignDelay), b.root, w, b.size);
    const r = ctx.W.cosign(ctx.kp.pub, w, b.seq, b.tree[idx], M.inclusionPath(idx, b.tree));
    check('W1 honest cosign accepted', r.ok, r.err);
  }
}
const signHead = (kp, h) => C.sign(kp, C.headMsg(h.programId, h.domain ?? DOM, h.notary, h.seq, h.size, h.root, h.firstAfter ?? 0n, h.lastAfter ?? 0n));
const head = (kp, seq, size, root, o = {}) => ({ programId: PID, notary: kp.pub, seq: BigInt(seq), size, root, firstAfter: 0n, lastAfter: 0n, ...o });

async function sEpoch(R) {
  const mode = R.bool(0.75) ? 'batch2' : R.pick(['batch1', 'epoch1', 'raw']);
  const ctx = notaryWorld(R, { epochLeaf: mode });
  const { W, kp } = ctx; const E = W.p.epochBatches;
  const total = E * R.range(1, 3) + R.int(E);
  for (let s = 0; s < total; s++) {
    W.advance(W.p.batchSlots);
    let b = postBatch(R, ctx);
    if (!b.ok && b.err === 'FoldFirst') {
      observe('E3 post_batch refused until the epoch is folded (FoldFirst)');
      W.advance(W.p.cosignWindow + 1);
      check('E3 fold then post', W.foldEpoch(kp.pub, (BigInt(s) - BigInt(W.p.ring)) / BigInt(E)).ok);
      b = postBatch(R, ctx);
    }
    check('E0 honest post accepted', b.ok, b.err);
    if (!b.ok) return;
    W.advance(W.p.cosignDelay + 1);
    cosignAll(R, ctx, b, R.int(5));
  }
  W.advance(W.p.cosignWindow + 1);
  const late = ctx.batches[ctx.batches.length - 1];
  const lw = ctx.witnesses.find(w => !(late.cosigners || []).includes(hex(w)));
  if (lw) { const on = W.notary(kp.pub).batches.get(late.seq); const li = C.sampleIndex(on.seed ?? C.fakeSlotHash(on.slot + W.p.cosignDelay), late.root, lw, late.size); check('E2 cosign after the window refused', !W.cosign(kp.pub, lw, late.seq, late.tree[li], M.inclusionPath(li, late.tree)).ok); }
  const n = W.notary(kp.pub);
  for (let e = 0n; (e + 1n) * BigInt(E) <= n.nextSeq; e++) if (!n.epochs.has(e)) { const fr = W.foldEpoch(kp.pub, e); check('E0 a complete epoch folds (E3 kept its roots)', fr.ok, fr.err); }
  check('E4 incomplete epoch refuses to fold', !W.foldEpoch(kp.pub, n.nextSeq / BigInt(E)).ok);
  for (const b of R.shuffle(ctx.batches).slice(0, 6)) {
    const ep = n.epochs.get(b.seq / BigInt(E));
    const k = R.int(b.size), r = b.receipts[k], p = M.inclusionPath(k, b.tree);
    const ring = W.ringHas(n, b.seq) ? W.verify(r, p) : null;
    if (ring) check('V1 honest receipt verifies (ring)', ring.ok, ring.err);
    if (ring?.ok) {   // V4 (AP-15): the cosigner set in cosign order and the sum of their bonds
      const idxs = (b.cosigners || []).map(w => W.witnesses.get(w).index), bond = (b.cosigners || []).reduce((a, w) => a + W.witnesses.get(w).bond, 0n);
      const known = !n.batches.get(b.seq).entryGone;
      if (!known) observe('V4 signers and signers_bond are empty once the cosign ring dropped the batch (FZ-08)');
      check('V4 verify returns the cosigner set and bond', !known || (JSON.stringify(ring.data.signers) === JSON.stringify(idxs) && ring.data.signers_bond === String(bond) && ring.data.witnesses === idxs.length),
        () => JSON.stringify({ got: [ring.data.signers, ring.data.signers_bond], want: [idxs, String(bond)] }));
      check('V4 signers_hash = chain over the cosigners', ring.data.signers_hash === C.signersHash((b.cosigners || []).map(w => Buffer.from(w, 'hex'))).toString('hex'));
    }
    if (!ep) continue;
    const onchain = n.batches.get(b.seq);
    const rec = { seq: b.seq, root: b.root, size: b.size, slot: onchain.slot, cosigns: onchain.cosigns.length, cosigners: [...onchain.cosigns] };
    const eproof = M.inclusionPath(Number(b.seq - ep.first), ep.leaves);
    const viaE = W.verifyEpoch(r, p, rec, eproof);
    check('V1 honest receipt verifies (epoch)', viaE.ok, viaE.err);
    if (ring?.ok && viaE.ok) {
      const strip = d => JSON.stringify({ ...d, signers: undefined, signers_bond: undefined, signers_fixed: undefined, signers_n: undefined, signers_known: undefined, witness_budget: undefined, via_epoch: undefined }); // known only while the cosign ring holds the batch (CONTRACT §3)
      const same = strip(ring.data) === strip(viaE.data);
      if (mode === 'batch2') check('E1 epoch proof = batch proof', same, () => JSON.stringify({ ring: ring.data, epoch: viaE.data }));
      else if (!same) observe(`E1 broken under the superseded epoch leaf '${mode}'`);
    }
    const lies = [['size', { ...rec, size: rec.size + 1 }], ['slot', { ...rec, slot: rec.slot + 1 }], ['cosigns', { ...rec, cosigns: rec.cosigns + 1, cosigners: [...rec.cosigners, hex(R.bytes(32))] }], ['seq', { ...rec, seq: rec.seq + 1n }]];
    if (rec.cosigners.length) lies.push(['cosigner set', { ...rec, cosigners: [hex(R.bytes(32)), ...rec.cosigners.slice(1)] }]);
    if (rec.cosigners.length > 1 && rec.cosigners[0] !== rec.cosigners[rec.cosigners.length - 1]) lies.push(['cosigner order', { ...rec, cosigners: [...rec.cosigners].reverse() }]);
    for (const [what, lie] of lies) {
      const v = W.verifyEpoch(r, p, lie, eproof);
      if (mode === 'batch2' || (mode === 'batch1' && !what.startsWith('cosigner'))) check('E5 epoch record lie refused: ' + what, !v.ok);
      else if (v.ok) observe(`E5 under the superseded leaf '${mode}' the epoch does not bind ${what}`);
    }
  }
}

/** AP-14 self-drain: the operator funds its own tab, settles to a series of fresh notaries it controls (fees fill their bonds first),
 *  draws, faults each from its own wallet, closes the tab, withdraws the treasury. The Fidelity Fund never shrinks on a fault, never
 *  drops below the third-party money it held, and the operator never ends with more lamports than it put in. */
function selfDrain(R) {
  const W = new World(PID, { faultBps: R.pick([1000n, 2500n]), faultCap: R.pick([100_000_000n, 10_000_000_000n]), bondTarget: R.pick([0n, 1_000_000n, 2_000_000_000n]) });
  const F0 = R.big(0n, 20_000_000_000n); W.pool.fidelity = F0; W.ext.deposits += F0;
  let opIn = 0n, opOut = 0n;
  const tab = W.openTab('operator', R.big(1n, 100_000_000_000n), 1_000_000_000_000n); opIn += W.tabs.get(tab.id).deposited;
  for (let i = R.range(1, 8); i > 0; i--) {
    const kp = C.keypair(R.bytes(32)), bond = R.pick([0n, 0n, 1_000n, R.big(0n, 100_000_000n)]);
    W.addNotary(kp.pub, 0, bond); opIn += bond;
    W.advance(R.range(1, 9000));
    if (R.bool(0.8)) W.settle(kp.pub, tab.id, R.big(1n, 100_000n));
    const n = W.notary(kp.pub);
    if (R.bool(0.3) && n.income > 0n) { const d = R.big(1n, n.income); if (W.drawOps(kp.pub, d).ok) opOut += d; }
    const seq = R.big(0n, 10n), size = R.range(1, 9), h1 = head(kp, seq, size, G.leafLike(R)), h2 = { ...h1, root: G.leafLike(R) };
    const before = W.pool.fidelity;
    const res = W.proveEquivocation(kp.pub, h1, signHead(kp, h1), h2, signHead(kp, h2), 'operator');
    check('F4 self-fault proof is valid', res.ok, res.err);
    if (res.ok) { opOut += res.bounty; check('F6 fund never shrinks on a fault (AP-14)', W.pool.fidelity >= before, `${before} → ${W.pool.fidelity}`); }
  }
  check('F6 third-party money in the fund stays (AP-14)', W.pool.fidelity >= F0, `${F0} → ${W.pool.fidelity}`);
  if (W.requestClose(tab.id, 'operator').ok) { W.advance(W.p.closeDelay); const c = W.closeTab(tab.id); if (c.ok) opOut += c.amount; }
  if (W.pool.treasury > 0n) { opOut += W.pool.treasury; W.withdrawTreasury(W.pool.treasury); }
  check('F8 self-faulting never profits the operator (AP-14)', opOut <= opIn, `in ${opIn} out ${opOut}`);
  for (const msg of W.invariants()) check('L/F state invariants after self-drain', false, msg);
}

/* ------------------------------------------------------------------ faults */
async function sFaults(R) {
  const ctx = notaryWorld(R, { epochBatches: 1000, ring: 1000, batchSlots: 1 });
  const { W, kp } = ctx;
  W.pool.fidelity = R.big(0n, 50_000_000_000n); W.ext.deposits += W.pool.fidelity;
  // fees through the notary so it has something to forfeit (bond first, then earnings)
  const tab = W.openTab('user', R.big(1n, 10_000_000_000n), 10_000_000_000n); if (R.bool(0.7)) W.settle(kp.pub, tab.id, R.big(1n, 50_000n));
  for (let s = R.range(1, 4); s > 0; s--) { W.advance(R.range(5, 30)); postBatch(R, ctx); }
  const B = () => R.pick(ctx.batches);
  // F1: an honest notary — no attack may pay
  const attempts = [];
  const b = B(), k = R.int(b.size), pr = b.promises[k];
  attempts.push(['omission with the true leaf', () => W.proveOmission(kp.pub, pr, pr.sig, { leaf: pr.leaf, proof: M.inclusionPath(k, b.tree) })]);
  attempts.push(['omission with a forged leaf', () => W.proveOmission(kp.pub, pr, pr.sig, { leaf: G.leafLike(R), proof: M.inclusionPath(k, b.tree) })]);
  if (b.size > 1) { const j = (k + 1) % b.size; attempts.push(['omission with a neighbour leaf and its proof', () => W.proveOmission(kp.pub, pr, pr.sig, { leaf: b.tree[j], proof: M.inclusionPath(j, b.tree) })]); }
  attempts.push(['omission with a bad signature', () => { const s = Buffer.from(pr.sig); s[R.int(64)] ^= 1; return W.proveOmission(kp.pub, { ...pr, leaf: G.leafLike(R) }, s, null); }]);
  attempts.push(['omission at index ≥ size, unsigned', () => W.proveOmission(kp.pub, { ...pr, index: b.size + R.int(3) }, pr.sig, null)]);
  attempts.push(['omission with an interior node as the other leaf', () => b.size >= 3 ? W.proveOmission(kp.pub, pr, pr.sig, { leaf: M.node(b.tree[0], b.tree[1]), proof: M.inclusionPath(k, b.tree).slice(1) }) : { ok: false }]);
  attempts.push(['omission with a promise for another program', () => { const other = R.bytes(32); const p2 = { ...pr, index: b.size + 1 }; return W.proveOmission(kp.pub, p2, C.sign(kp, C.promiseMsg(other, W.domain, kp.pub, p2.seq, p2.index, p2.leaf, p2.issueSlot)), null); }]);
  attempts.push(['omission with a promise signed for another cluster (A2-09)', () => { const p2 = { ...pr, index: b.size + 1 }; return W.proveOmission(kp.pub, p2, C.sign(kp, C.promiseMsg(PID, R.bytes(32), kp.pub, p2.seq, p2.index, p2.leaf, p2.issueSlot)), null); }]);
  attempts.push(['late with a promise signed for another cluster (A2-09)', () => { const p2 = { ...pr, seq: W.notary(kp.pub).nextSeq + 2n, issueSlot: BigInt(W.slot + 50) }; return W.proveLate(kp.pub, p2, C.sign(kp, C.promiseMsg(PID, R.bytes(32), kp.pub, p2.seq, p2.index, p2.leaf, p2.issueSlot))); }]);
  attempts.push(['equivocation: two heads signed for another cluster (A2-09)', () => { const d = R.bytes(32), h1 = head(kp, b.seq, b.size, G.leafLike(R), { domain: d }), h2 = { ...h1, root: G.leafLike(R) }; return W.proveEquivocation(kp.pub, h1, signHead(kp, h1), h2, signHead(kp, h2)); }]);
  attempts.push(['late on a batch posted in time', () => { W.advance(W.p.maxMergeSlots + 5); return W.proveLate(kp.pub, pr, pr.sig); }]);
  attempts.push(['late with the promise edited to a future seq', () => W.proveLate(kp.pub, { ...pr, seq: W.notary(kp.pub).nextSeq + 5n }, pr.sig)]);
  attempts.push(['late with the issue slot edited into the future', () => W.proveLate(kp.pub, { ...pr, issueSlot: BigInt(W.slot + 1000) }, pr.sig)]);
  attempts.push(['equivocation with the honest head twice', () => { const h = head(kp, b.seq, b.size, b.root); const s = signHead(kp, h); return W.proveEquivocation(kp.pub, h, s, h, s); }]);
  attempts.push(['equivocation: honest head vs chain', () => { const h = head(kp, b.seq, b.size, b.root); return W.proveEquivocation(kp.pub, h, signHead(kp, h), null, null); }]);
  attempts.push(['equivocation: honest heads differing only in the after range', () => { const h1 = head(kp, b.seq, b.size, b.root, { firstAfter: 1n }), h2 = head(kp, b.seq, b.size, b.root, { lastAfter: 9n }); return W.proveEquivocation(kp.pub, h1, signHead(kp, h1), h2, signHead(kp, h2)); }]);
  attempts.push(['equivocation with a forged second head', () => { const h = head(kp, b.seq, b.size, b.root); const h2 = { ...h, root: G.leafLike(R) }; return W.proveEquivocation(kp.pub, h, signHead(kp, h), h2, R.bytes(64)); }]);
  attempts.push(['equivocation: head signed for another program', () => { const h = head(kp, b.seq, b.size, G.leafLike(R), { programId: R.bytes(32) }); return W.proveEquivocation(kp.pub, h, signHead(kp, h), null, null); }]);
  attempts.push(['equivocation: a promise signature replayed as a head', () => W.proveEquivocation(kp.pub, head(kp, b.seq, b.size, G.leafLike(R)), pr.sig, null, null)]);
  attempts.push(['equivocation with two heads of different seqs', () => { const b2 = B(); if (b2.seq === b.seq) return { ok: false }; const h1 = head(kp, b.seq, b.size, b.root), h2 = head(kp, b2.seq, b2.size, b2.root); return W.proveEquivocation(kp.pub, h1, signHead(kp, h1), h2, signHead(kp, h2)); }]);
  const fund0 = W.pool.fidelity;
  for (const [what, f] of R.shuffle(attempts)) { const r = f(); check('F1 no payout without a valid proof: ' + what, !r.ok, `paid ${r.bounty}`); }
  check('F1 fund untouched by refused proofs', W.pool.fidelity === fund0 && W.notary(kp.pub).status === 'active');
  // F4: a dishonest notary — the right proof is accepted, pays min(cap, fund·bps, forfeited) and voids its seq and later
  const kind = R.pick(['omission', 'omission-size', 'late', 'late-future-issue', 'equivocation', 'equivocation-chain']);
  let proof, faultSeq;
  W.advance(R.range(1, 20));
  if (kind === 'omission') { const size = R.range(1, 10), om = R.int(size); const bb = postBatch(R, ctx, { size, omit: om }); faultSeq = bb.seq; proof = () => W.proveOmission(kp.pub, bb.promises[om], bb.promises[om].sig, { leaf: bb.tree[om], proof: M.inclusionPath(om, bb.tree) }); }
  else if (kind === 'omission-size') { const size = R.range(2, 10), t = R.range(1, size - 1); const bb = postBatch(R, ctx, { size, truncate: t }); faultSeq = bb.seq; const p = bb.promises[R.range(t, size - 1)]; proof = () => W.proveOmission(kp.pub, p, p.sig, null); }
  else if (kind === 'late' || kind === 'late-future-issue') {
    const seq = W.notary(kp.pub).nextSeq + BigInt(R.int(3)); faultSeq = seq;
    const p = { seq, index: R.int(50), leaf: G.leafLike(R), issueSlot: BigInt(kind === 'late' ? W.slot : W.slot + R.range(1, 500)) };
    const sig = C.sign(kp, C.promiseMsg(PID, W.domain, kp.pub, p.seq, p.index, p.leaf, p.issueSlot));
    if (kind === 'late') { check('F1 not late before max_merge_slots', !W.proveLate(kp.pub, p, sig).ok); W.advance(W.p.maxMergeSlots + 1); }
    proof = () => W.proveLate(kp.pub, p, sig);
  } else if (kind === 'equivocation') {
    const seq = R.bool() ? b.seq : W.notary(kp.pub).nextSeq + 3n; faultSeq = seq;
    const size = R.range(1, 50), r1 = G.leafLike(R), same = R.bool(0.2);
    const h1 = head(kp, seq, size, r1), h2 = head(kp, seq, same ? size + 1 : size, same ? r1 : G.leafLike(R));
    proof = () => W.proveEquivocation(kp.pub, h1, signHead(kp, h1), h2, signHead(kp, h2));
  } else { faultSeq = b.seq; const h = head(kp, b.seq, b.size, G.leafLike(R)); proof = () => W.proveEquivocation(kp.pub, h, signHead(kp, h), null, null); }
  const fundBefore = W.pool.fidelity, nn = W.notary(kp.pub), forfeit = nn.bond + nn.income;
  const paid = proof();
  check('F4 a valid proof is accepted: ' + kind, paid.ok, paid.err);
  if (!paid.ok) return;
  const want = [W.p.faultCap, fundBefore * W.p.faultBps / 10_000n, forfeit].reduce((x, y) => (y < x ? y : x));
  check('F5 bounty = min(fault_cap, fund_before × fault_bps, forfeited)', paid.bounty === want && paid.forfeited === forfeit, `${paid.bounty} vs ${want}`);
  check('F6 fund never shrinks on a fault (AP-14)', paid.fundAfter >= paid.fundBefore, `${paid.fundBefore} → ${paid.fundAfter}`);
  check('F2 the same proof is refused the second time', !proof().ok);
  // AP-24: a proof for an earlier seq stays open on a faulted notary; it lowers fault_seq and pays nothing (nothing left to forfeit)
  if (faultSeq > 0n) {
    const s0 = R.big(0n, faultSeq - 1n), h1 = head(kp, s0, 3, G.leafLike(R)), h2 = { ...h1, root: G.leafLike(R) };
    const r2 = W.proveEquivocation(kp.pub, h1, signHead(kp, h1), h2, signHead(kp, h2));
    check('F9 an earlier-seq proof on a faulted notary is accepted (AP-24)', r2.ok, r2.err);
    if (r2.ok) { check('F9 it pays nothing more', r2.bounty === 0n); check('F9 fault_seq = the earliest proven seq', nn.faultSeq === s0); faultSeq = s0; }
  }
  W.advance(1);
  check('V2 faulted notary cannot post', !postBatch(R, ctx).ok);
  const seq = nn.nextSeq, rr = { ...G.receipt(R, { notary: kp.pub, seq, index: 0 }), flags: 0 };
  nn.batches.set(seq, { seq, root: C.leaf(rr), size: 1, slot: W.slot, firstAfter: 0, lastAfter: 0, cosigns: [] }); nn.nextSeq = seq + 1n; // forced, bypassing post_batch
  check('V2 no verify on a faulted notary\'s later batch', !W.verify(rr, []).ok);
  nn.batches.delete(seq); nn.nextSeq = seq;
  for (const old of ctx.batches) {   // V3 / V5 (AP-05, AP-24): seq < fault_seq verifies, seq ≥ fault_seq never does
    const j = old.tree.findIndex((l, i) => i < old.leaves.length && l.equals(old.leaves[i])); if (j < 0) continue;
    const v = W.verify(old.receipts[j], M.inclusionPath(j, old.tree));
    if (old.seq < nn.faultSeq) check('V3 batches before fault_seq still verify', v.ok, v.err);
    else check('V5 seq ≥ fault_seq never verifies', !v.ok);
  }
  selfDrain(R);
  for (const msg of W.invariants()) check('L/F state invariants after faults', false, msg);
}

/* ------------------------------------------------------------------ money walk */
async function sWalk(R) {
  const W = new World(PID, { maxSettle: R.pick([100_000n, 5_000_000n, DEFAULTS.maxSettle]), daySlots: R.pick([50, 500, 216_000]), closeDelay: R.pick([5, 100]),
    faultBps: R.pick([0n, 500n, 1000n, 2500n]), faultCap: R.pick([0n, 100_000n, DEFAULTS.faultCap]), bondTarget: R.pick([0n, 200_000n, DEFAULTS.bondTarget]), feePerCall: R.pick([0n, 1n, 50_000n, 77_777n]),
    split: R.bool(0.8) ? DEFAULTS.split : (() => { const a = BigInt(R.int(10_001)), b = BigInt(R.int(10_001 - Number(a))), c = BigInt(R.int(10_001 - Number(a + b))); return { ops: a, witness: b, fidelity: c, treasury: 10_000n - a - b - c }; })() });
  const notaries = [];
  const addNotary = () => { const kp = C.keypair(R.bytes(32)); W.addNotary(kp.pub, R.pick([0, 1, 2]), R.pick([0n, 0n, 1_000_000n, R.big(0n, 2_000_000_000n)])); notaries.push(kp); };
  for (let i = R.range(1, 3); i > 0; i--) addNotary();
  const owners = ['alice', 'bob', 'carol'];
  const wits = Array.from({ length: 3 }, () => R.bytes(32));
  for (const w of wits) W.registerWitness(w, R.pick([0n, R.big(0n, 500_000_000n)]));
  const snap = () => JSON.stringify({ p: W.pool, b: W.bonds, e: W.ext, t: [...W.tabs.values()].map(t => [t.balance, t.settled, t.daySpent, t.closed, t.closeAt, [...t.meters]]), w: [...W.witnesses.values()].map(w => [w.earned, w.bond]), n: [...W.notaries.values()].map(n => [n.bond, n.income, n.status, n.faultSeq]) }, (k, v) => typeof v === 'bigint' ? String(v) : v);
  for (let s = R.range(20, 60); s > 0; s--) {
    W.advance(R.range(0, 40));
    const tabs = [...W.tabs.keys()];
    const before = snap(), fundBefore = W.pool.fidelity, wBonds = W.bonds.witness;
    let r, name; const tab = tabs.length ? R.pick(tabs) : 0, nk = R.pick(notaries);
    switch (R.int(15)) {
      case 0: case 1: name = 'open'; r = W.openTab(R.pick(owners), R.pick([0n, 1n, 50_000n, 10_000_000n, R.big(1n, 2_000_000_000n)]), R.pick([0n, 50_000n, 1_000_000n, R.big(0n, 100_000_000n)]), R.pick([0, 0, 1, 2])); break;
      case 2: name = 'top_up'; r = W.topUp(tab, R.big(0n, 100_000_000n)); break;
      case 3: case 4: case 5: { name = 'settle'; const t = W.tabs.get(tab); const done = t?.meters.get(hex(nk.pub)) ?? 0n;
        r = W.settle(nk.pub, tab, done + R.pick([0n, -1n, 1n, 2n, 20n, 1000n, R.big(0n, 1_000_000n), (1n << 63n)])); break; }
      case 6: name = 'request_close'; r = W.requestClose(tab, R.bool(0.85) ? W.tabs.get(tab)?.owner : 'mallory'); break;
      case 7: name = 'close'; if (R.bool(0.5)) W.advance(W.p.closeDelay); r = W.closeTab(tab); break;
      case 8: { name = 'cosign-pay'; const n = W.notary(nk.pub); const w = W.witnesses.get(hex(R.pick(wits))); const pay = n.witnessAccrued / 3n; n.witnessAccrued -= pay; w.earned += pay; W.witnessAllocated += pay; r = { ok: true }; break; }
      case 9: name = 'claim_witness'; r = W.claimWitness(R.pick(wits)); break;
      case 10: name = 'withdraw_treasury'; r = W.withdrawTreasury(R.pick([1n, W.pool.treasury, W.pool.treasury + 1n])); break;
      case 11: { name = 'draw_ops'; const n = W.notary(nk.pub); r = W.drawOps(nk.pub, R.pick([1n, n.income, n.income + 1n, W.pool.ops])); break; }
      case 12: name = 'fresh notary'; addNotary(); r = { ok: true }; break;
      case 13: { name = 'self-fault'; const h1 = head(nk, R.big(0n, 5n), R.range(1, 5), G.leafLike(R)), h2 = { ...h1, root: G.leafLike(R) };
        r = W.proveEquivocation(nk.pub, h1, signHead(nk, h1), h2, signHead(nk, h2), 'operator');
        if (r.ok) { check('F6 fund never shrinks on a fault (AP-14)', W.pool.fidelity >= fundBefore, `${fundBefore} → ${W.pool.fidelity}`); check('F7 no witness slash on a fault (AP-15)', W.bonds.witness === wBonds); }
        break; }
      case 14: { name = 'fault with a forged head'; const h1 = head(nk, R.big(0n, 5n), 1, G.leafLike(R)), h2 = { ...h1, root: G.leafLike(R) };
        r = W.proveEquivocation(nk.pub, h1, signHead(nk, h1), h2, R.bytes(64)); check('F1 forged evidence never pays', !r.ok); break; }
    }
    if (!r.ok) check('L4 a refused operation changes nothing: ' + name, snap() === before, r.err);
    if (name === 'settle' && r.ok) {
      const t = W.tabs.get(tab), fee = t.fee < W.p.feePerCall ? t.fee : W.p.feePerCall;
      check('S6 settle within every cap', r.delta <= W.p.maxSettle && t.daySpent <= t.dailyCap && t.balance >= 0n && r.delta === r.calls * fee);
      check('S5 split sums to the fee', r.split.ops + r.split.witness + r.split.fidelity + r.split.treasury === r.delta);
      for (const k of ['ops', 'witness', 'fidelity']) check('S7 split share = floor(fee × bps)', r.split[k] === r.delta * W.p.split[k] / 10_000n);
      const tf = r.delta * W.p.split.treasury / 10_000n;
      check('S7 treasury takes its share plus at most 3 lamports of dust', r.split.treasury >= tf && r.split.treasury - tf <= 3n);
    }
    for (const msg of W.invariants()) check('L/S/F state invariant', false, `${name}: ${msg}`);
  }
  for (const t of W.tabs.values()) if (t.closed) check('S8 no settle on a closed tab', !W.settle(notaries[0].pub, t.id, (t.meters.get(hex(notaries[0].pub)) ?? 0n) + 1n).ok);
}

/* ------------------------------------------------------------------ lives (round 3): CONTRACT §2/§8 after audit 2 */
// Life model (fuzz/model/life.mjs) under random operation sequences: reservations (A2-04/A2-16), exempt calls dropped never blocking
// (A2-02/03), the owner-signed refresh_exempt, the retired settle window and its witness share to the treasury (A2-07), free_meter
// (A2-05), activated-only settle/draw (FZ-12), witness owners must be wallets (FZ-11), vouches only by witnesses registered before the
// proposal (FZ-14), zero-budget batches spaced by batch_slots / 2 (A2-18), then the one-run wind-down. Every refused operation must leave
// the state byte-identical (L4); the invariants of World + Life hold after every step.
const lifeSnap = W => JSON.stringify(W, (k, v) => typeof v === 'bigint' ? String(v) : v instanceof Map ? [...v] : v instanceof Set ? [...v] : (v && v.type === 'Buffer' && Array.isArray(v.data)) ? Buffer.from(v.data).toString('hex') : v);
async function sLife(R) {
  const P = { daySlots: R.pick([30, 200]), exemptQuota: R.pick([3, 10]), exemptSlots: R.pick([10, 50]), holderMin: 100n, minTabDeposit: 1n, maxTabDeposit: 10n ** 12n,
    feePerCall: R.pick([1n, 1000n, 7777n]), maxSettle: R.pick([5000n, 10n ** 9n]), closeDelay: R.pick([3, 20]), batchSlots: R.pick([1, 6, 20]), cring: R.range(2, 6), ring: 64, epochBatches: 32,
    cosignDelay: 0, cosignWindow: 50, cosignK: R.range(1, 4), notaryDelay: R.pick([1, 5]), measurementDelay: R.pick([1, 5]), unbondSlots: R.pick([2, 30]), witnessUnbond: R.pick([2, 10]),
    witnessBond: 10n, vouchMinBond: R.pick([10n, 50n]), vouchAge: R.pick([0, 5, 40]), vouchWeightCap: 100n, vouchQuorum: R.range(1, 3), vouchQuorumBond: R.pick([10n, 150n]),
    retireSettleSlots: R.pick([3, 25]), bondTarget: R.pick([0n, 5000n, 10n ** 9n]), reservations: R.bool(0.85), freeBatchSpacing: R.bool(0.85) };
  const W = new Life(PID, P); W.rootMint = true; W.genesisRequired = R.bool(0.5);
  const notaries = [], wits = [], owners = ['ann', 'ben', 'cat'], digests = [];
  const bags = { ann: R.pick([0n, 500n]), ben: R.pick([0n, 99n, 100n]), cat: 1000n };
  const pickN = (f = () => true) => R.pick(notaries.filter(k => f(W.notary(k))));
  for (let i = R.range(1, 3); i > 0; i--) { const kp = C.keypair(R.bytes(32)); W.proposeNotary(kp.pub, 0, null, 'ops'); notaries.push(kp.pub); }
  W.advance(P.notaryDelay); for (const n of notaries) W.activateNotary(n);
  for (const o of owners) W.openTab(o, R.pick([50_000n, 10n ** 7n]), 10n ** 9n, 0);
  for (let s = R.range(25, 70); s > 0; s--) {
    W.advance(R.pick([0, 1, 1, 2, 5, R.int(40)]));
    const before = lifeSnap(W);
    const tabs = [...W.tabs.keys()], tab = tabs.length ? R.pick(tabs) : 0;
    let r = { ok: true }, name;
    switch (R.int(22)) {
      case 0: { name = 'propose_notary'; const kp = C.keypair(R.bytes(32)), g = R.pick([0, 0, 1, 2]); const d = g ? (digests.length && R.bool(0.9) ? R.pick(digests) : R.bytes(32)) : null;
        r = W.proposeNotary(kp.pub, g, d, 'ops'); if (r.ok) notaries.push(kp.pub); break; }
      case 1: { name = 'measurement'; if (!digests.length || R.bool(0.3)) { const d = R.bytes(32); r = W.proposeMeasurement(d); if (r.ok) digests.push(d); } else r = R.bool(0.8) ? W.activateMeasurement(R.pick(digests)) : W.retireMeasurement(R.pick(digests)); break; }
      case 2: { name = 'vouch'; const n = pickN(n => n.status === 'proposed'), w = wits.length ? R.pick(wits) : null; if (!n || !w) continue;
        const mn = W.notary(n), mw = W.witnesses.get(hex(w)); r = W.vouch(n, w);
        if (r.ok) check('FZ-14 a vouch only from a witness registered before the proposal', mw.registered < mn.proposedSlot, `${mw.registered} vs ${mn.proposedSlot}`);
        break; }
      case 3: { name = 'activate'; const n = pickN(n => n.status === 'proposed'); if (!n) continue; r = W.activateNotary(n); break; }
      case 4: { name = 'retire'; const n = pickN(n => n.status === 'proposed' || n.status === 'active'); if (!n || R.bool(0.5)) continue;
        const t0 = W.pool.treasury, acc = W.notary(n).witnessAccrued; r = W.retireNotary(n);
        if (r.ok) check('A2-07 retire moves the unassigned witness accrual to the treasury', W.pool.treasury === t0 + acc && W.notary(n).witnessAccrued === 0n);
        break; }
      case 5: { name = 'register_witness'; const kind = R.pick(['wallet', 'wallet', 'wallet', 'pda', 'sysvar', 'program', 'token-account']), w = R.bytes(32);
        r = W.registerWitness(w, R.pick([5n, 10n, 60n, 120n]), 'o', kind); if (r.ok) wits.push(w);
        check('FZ-11 only a wallet owns a witness', !r.ok || kind === 'wallet', kind);
        if (W.genesisRequired && r.ok && R.bool(0.4)) W.setGenesis(w);
        break; }
      case 6: { name = 'leave/close witness'; const w = wits.length ? R.pick(wits) : null; if (!w) continue; r = R.bool(0.5) ? W.requestLeave(w) : W.closeWitness(w); break; }
      case 7: { name = 'open_tab'; r = W.openTab(R.pick(owners), R.pick([0n, 1000n, 50_000n, 10n ** 7n]), R.pick([1n, 7777n, 10n ** 6n, 10n ** 9n]), R.pick([0, 0, 1, 2])); break; }
      case 8: { name = 'top_up'; r = W.topUp(tab, R.pick([1n, 5000n, 10n ** 6n])); break; }
      case 9: case 10: { name = 'reserve'; const n = R.bool(0.8) ? pickN(n => n.status === 'active') : pickN(); if (!n || !tab) continue; const t = W.tabs.get(tab);
        const cur = t?.res?.get(hex(n))?.reserved ?? 0n; const want = R.pick([cur, cur + 1n, cur + R.big(1n, 20_000n), cur + (t ? t.balance : 0n), cur > 0n ? cur - 1n : 0n]);
        r = W.reserve(n, tab, want, R.bool(0.95) ? t?.generation : (t?.generation ?? 0) + 1);
        if (r.ok) check('A2-04 a reservation comes only from what no other notary holds', W.tabs.get(tab).res.get(hex(n)).reserved === want);
        break; }
      case 11: case 12: case 13: { name = 'settle'; const n = R.bool(0.6) ? pickN(n => n.status !== 'proposed' && n.status !== 'faulted') : pickN(); if (!n || !tab) continue; const t = W.tabs.get(tab), k = hex(n);
        const done = t?.meters.get(k) ?? 0n, ex0 = t?.exempts?.get(k) ?? 0n, mn = W.notary(n);
        const un = W.unspent(tab, n), st = mn.status, was = mn.wasActive, slotOk = W.maySettle(mn);
        const holder = R.pick([null, t?.owner, t?.owner, R.pick(owners)]);
        const dEx = R.pick([0n, 0n, 1n, 4n, 20n]);
        const h = holder ? W.holders.get(holder) : null, day = Math.floor(W.slot / W.p.daySlots);
        const used0 = h ? (h.day === day ? h.used : 0n) : 0n;
        const accTr = W.pool.treasury, accW = W.pool.witness;
        r = W.settleX(n, tab, { paid: done + R.pick([0n, 1n, 3n, 50n, 10_000n]), exempt: ex0 + dEx, tin: 0n, tout: R.pick([0n, BigInt(s)]) }, t?.generation ?? null, holder);
        if (r.ok) {
          check('FZ-12 only an activated notary settles; a retired one only within retire_settle_slots (A2-07)', was && (st === 'active' || slotOk), st);
          if (P.reservations) check('A2-04 a settle never moves more than the unspent reservation', r.delta <= un, `${r.delta} > ${un}`);
          check('A2-02 exempt admitted ≤ new exempt calls, the rest dropped', r.exempt + r.dropped === dEx);
          if (r.exempt > 0n) { const hh = W.holders.get(t.owner); check('X1 exempt within the owner\'s daily quota', hh.used <= BigInt(W.p.exemptQuota) && hh.tab === tab, `${hh.used}`); }
          if (holder !== t.owner || !h || h.tab !== tab) check('X1 no exemption without the owner\'s holder on this tab', r.exempt === 0n);
          else if (h.until + W.p.daySlots >= W.slot) check('A2-03 quota clamped: admitted = min(new, quota − used)', r.exempt === (dEx < BigInt(W.p.exemptQuota) - used0 ? dEx : (BigInt(W.p.exemptQuota) > used0 ? BigInt(W.p.exemptQuota) - used0 : 0n)));
          if (st === 'retired') check('A2-07 a retired notary\'s witness share goes to the treasury', W.pool.witness === accW && W.pool.treasury - accTr === r.split.treasury && r.split.witness === 0n);
        } else if (r.err === 'NotaryState') check('FZ-12 / A2-07 refusal is right', !(was && slotOk));
        break; }
      case 14: { name = 'refresh_exempt'; if (!tab) continue; const t = W.tabs.get(tab); const src = R.bool(0.8) ? t.owner : R.pick(owners), signer = R.bool(0.8) ? t.owner : R.pick(owners);
        r = W.refreshExempt(tab, { accountOwner: src, mintOk: R.bool(0.9), whole: bags[src], signer });
        if (r.ok) check('A2-02/03 refresh_exempt is signed by the tab owner', signer === t.owner);
        break; }
      case 15: { name = 'free_meter'; const n = pickN(); if (!n || !tab) continue; const mn = W.notary(n), t = W.tabs.get(tab);
        const had = t?.meters?.has(hex(n)), un = W.unspent(tab, n);
        r = W.freeMeter(n, tab);
        if (r.ok) { check('A2-05 free_meter only for a faulted notary or a retired one past its window', mn.status === 'faulted' || (mn.status === 'retired' && W.slot > mn.retiredSlot + W.p.retireSettleSlots)); check('A2-16 the freed slot releases its unspent reservation', had && W.unspent(tab, n) === 0n, `${un}`); }
        break; }
      case 16: { name = 'fault'; const n = pickN(n => n.status !== 'proposed'); if (!n || R.bool(0.6)) continue; const mn = W.notary(n);
        const fb = W.pool.fidelity; r = W._open(n, mn.nextSeq)[1] ? { ok: false, err: 'state' } : W._pay(mn, 'equivocation', 'x', mn.nextSeq);
        if (r.ok) check('F6 fund never shrinks on a fault', W.pool.fidelity >= fb);
        break; }
      case 17: case 18: { name = 'post_batch'; const n = pickN(n => n.status === 'active'); if (!n) continue; const mn = W.notary(n);
        const lf = G.leafLike(R), prevFree = mn.lastFreePost, wouldBudget = mn.witnessAccrued;
        r = W.postBatch(n, { seq: mn.nextSeq, root: lf, size: 1, firstAfter: 0, lastAfter: 0 });
        if (r.ok) { const b = mn.batches.get(mn.nextSeq - 1n); (mn.leaves ||= new Map()).set(b.seq, lf);
          if (b.budget === 0n && P.freeBatchSpacing && prevFree != null) check('A2-18 zero-budget batches at least batch_slots / 2 apart', W.slot >= prevFree + Math.floor(P.batchSlots / 2), `${prevFree} → ${W.slot}`); }
        else if (r.err === 'FreeBatchTooSoon') check('A2-18 refused only for a zero budget', wouldBudget === 0n);
        break; }
      case 19: { name = 'cosign'; const n = pickN(n => n.batches.size > 0), w = wits.length ? R.pick(wits) : null; if (!n || !w) continue; const mn = W.notary(n);
        const b = R.pick([...mn.batches.values()]); r = W.cosign(n, w, b.seq, mn.leaves.get(b.seq), [], null); break; }
      case 20: { name = 'request_close/close'; if (!tab) continue; const t = W.tabs.get(tab); r = t.closeAt === null ? W.requestClose(tab, t.owner) : W.closeTab(tab); break; }
      case 21: { name = 'draw/withdraw'; const n = pickN(); if (!n) continue; const mn = W.notary(n);
        r = R.bool(0.5) ? W.drawOps(n, R.pick([1n, mn.income])) : W.withdrawBond(n);
        if (r.ok) check('FZ-12 draw/withdraw only for a notary that was activated, or a bond after retiring', mn.wasActive || r.amount !== undefined);
        break; }
    }
    if (!r.ok) check('L4 a refused operation changes nothing: ' + name, lifeSnap(W) === before, r.err);
    const ok = `${name}: ${r.ok ? 'ok' : r.err}`; (out.lifeOps ||= {})[ok] = (out.lifeOps[ok] || 0) + 1;
    for (const msg of W.invariants()) check('L/R/S/X life invariant', false, `${name}: ${msg}`);
  }
  // the one-run wind-down from wherever the walk stopped
  W.closeBegin();
  check('Z after close_begin: no tab, witness or batch', !W.openTab('ann', 1000n, 1000n).ok && !W.registerWitness(R.bytes(32), 100n, 'o').ok);
  for (const t of W.tabs.values()) if (!t.closed) W.closeTab(t.id);
  for (const k of wits) W.closeWitness(k, true);
  for (const o of owners) if (W.holders.has(o)) W.closeHolder(o, true);
  for (const n of notaries) { for (const e of W.notary(n).epochs.keys()) W.closeEpoch(n, e); W.closeNotary(n); }
  for (const d of digests) W.closeMeasurement(d);
  const cc = W.closeConfig();
  check('Z close_config once everything is closed', cc.ok, cc.err);
  for (const msg of W.invariants()) check('Z every lamport back (model)', false, msg);
}

/* ------------------------------------------------------------------ tab tokens */
async function sToken(R) {
  const kp = C.keypair(R.bytes(32)), tab = R.bytes(32), exp = R.edgeU64(), hash = sha256(kp.pub);
  const tok = C.tabToken(PID, DOM, kp, tab, exp);
  const slot = exp > 0n ? R.big(0n, exp) : 0n;
  const ctxT = { programId: PID, domain: DOM, tab, sessionKeyHash: hash, slot };
  check('T2 token for another cluster refused (A2-09)', C.checkTabToken(tok, { ...ctxT, domain: R.bytes(32) }) === 'signature');
  check('T1 valid token accepted', C.checkTabToken(tok, ctxT) === null, C.checkTabToken(tok, ctxT));
  check('T2 token for another program refused (AP-17)', C.checkTabToken(tok, { ...ctxT, programId: R.bytes(32) }) === 'signature');
  if (exp < (1n << 64n) - 1n) check('T2 expired refused', C.checkTabToken(tok, { ...ctxT, slot: exp + 1n }) === 'expired');
  check('T2 other tab refused', C.checkTabToken(tok, { ...ctxT, tab: R.bytes(32) }) !== null);
  check('T2 other session key refused', C.checkTabToken(C.tabToken(PID, DOM, C.keypair(R.bytes(32)), tab, exp), ctxT) !== null);
  const b = Buffer.from(tok, 'base64url'); const pos = R.int(b.length); b[pos] ^= 1 << R.int(8);
  check('T2 any flipped bit refused', C.checkTabToken(b.toString('base64url'), ctxT) !== null, `byte ${pos}`);
  check('T2 padded / non-canonical form refused', C.checkTabToken(tok + '=', ctxT) !== null);
  if (T.gateway) { const gm = Buffer.from(T.gateway.receipt.tabMessage(PID, DOM, tab, kp.pub, exp)); check('D4 gateway tab message = model (TAB-2 with the domain)', gm.equals(C.tabMsg(PID, DOM, tab, kp.pub, exp))); }
  if (T.sdk?.verifyTabToken) {
    const v = await T.sdk.verifyTabToken(tok, { programId: PID, domain: DOM, currentSlot: slot, sessionKeyHash: hex(hash) }).catch(e => ({ ok: false, reason: e.message }));
    check('D4 sdk accepts the model token', v.ok, v.reason);
    const v2 = await T.sdk.verifyTabToken(b.toString('base64url'), { programId: PID, domain: DOM, currentSlot: slot, sessionKeyHash: hex(hash) }).catch(() => ({ ok: false }));
    check('D4 sdk refuses a flipped bit', !v2.ok, `byte ${pos}`);
  }
}

/* ------------------------------------------------------------------ canonicalisation: requests */
const ATTACKS = [
  ['duplicate key', v => v.replace(/^\{/, '{"model":"a","model":"b",')],
  ['lone high surrogate', v => v.replace(/^\{/, '{"x":"\\ud800",')],
  ['lone low surrogate', v => v.replace(/^\{/, '{"x":"a\\udc00b",')],
  ['integer beyond 2^53', v => v.replace(/^\{/, '{"seed":12345678901234567891,')],
  ['invalid UTF-8', v => Buffer.concat([Buffer.from('{"x":"'), Buffer.from([0xc3, 0x28]), Buffer.from('",' + v.slice(1))])],
  ['BOM', v => '﻿' + v],
  ['trailing comma', v => v.replace(/\}$/, ',}')],
  ['NaN', v => v.replace(/^\{/, '{"t":NaN,')],
  ['raw control char', v => v.replace(/^\{/, '{"x":"a\u0001b",')],
];
function gwBody(env) { return Buffer.from(T.gateway.json.jcs(env.body), 'utf8'); }
function gwRequest(provider, bytes) {
  const body = T.gateway.json.parseStrict(bytes);
  const endpoint = provider === 'anthropic' ? 'anthropic.messages' : 'chat.completions';
  return T.gateway.canon.requestEnvelope({ provider, endpoint, model: typeof body.model === 'string' ? body.model : '', headers: {}, body });
}
async function sCanon(R) {
  const provider = R.pick(['anthropic', 'openai']);
  const v = { model: R.pick(G.MODELS), max_tokens: R.range(1, 4096), messages: Array.from({ length: R.range(1, 3) }, () => ({ role: R.pick(['user', 'assistant']), content: G.ustr(R, 80) })) };
  for (let i = R.int(3); i > 0; i--) v[R.pick(['temperature', 'metadata', 'tools', 'system', 'top_p', 'x', 'constructor', 'toString'])] = G.jsonValue(R, 1);
  const t1 = G.render(R, v), t2 = G.render(R, v);
  const c1 = K.canonicalRequest(provider, t1), c2 = K.canonicalRequest(provider, t2);
  check('C1 equal JSON, one commit (key order, whitespace, escapes, number spelling)', c1.equals(c2), () => `${t1.slice(0, 120)} | ${t2.slice(0, 120)}`);
  check('C1 reference = JCS of the value', c1.equals(Buffer.from(K.jcs(JSON.parse(t1)), 'utf8')));
  // C6 transport fields do not change the commit
  const ts = G.render(R, { ...v, stream: true, ...(provider === 'openai' && R.bool() ? { stream_options: { include_usage: true } } : {}) });
  check('C6 stream flag not committed', K.canonicalRequest(provider, ts).equals(c1));
  // C3 any real difference changes the commit (NFC vs NFD, one char, one key)
  const m = structuredClone(v); const msg = R.pick(m.messages);
  const nfd = msg.content.normalize('NFD');
  if (nfd !== msg.content) { msg.content = nfd; check('C3 NFC ≠ NFD (no normalisation)', !K.canonicalRequest(provider, JSON.stringify(m)).equals(c1)); }
  const m2 = structuredClone(v); m2.messages[0].content += R.pick(['​', ' ', 'a', '\u0000', '😀']);
  check('C3 one more char, another commit', !K.canonicalRequest(provider, JSON.stringify(m2)).equals(c1));
  const m3 = { ...v, [R.pick(['metadata2', 'Model', 'model '])]: null };
  check('C3 one more key, another commit', !K.canonicalRequest(provider, JSON.stringify(m3)).equals(c1));
  // C4 ambiguous inputs are refused, never normalised
  const [what, f] = R.pick(ATTACKS);
  const bad = f(t1);
  check('C4 reference refuses: ' + what, throws(() => K.canonicalRequest(provider, bad)));
  if (T.gateway) {
    let g1, g2;
    try { g1 = gwBody(gwRequest(provider, Buffer.from(t1))); g2 = gwBody(gwRequest(provider, Buffer.from(t2))); } catch (e) { g1 = g2 = null; observe('gateway refused a valid request: ' + e.message.slice(0, 80)); }
    if (g1) {
      check('D5 gateway: equal JSON, one commit', g1.equals(g2), () => `${t1.slice(0, 100)} | ${t2.slice(0, 100)}`);
      check('D5 gateway body = reference', g1.equals(c1), () => `${g1.toString().slice(0, 120)} vs ${c1.toString().slice(0, 120)}`);
      check('D5 gateway: stream flag not committed', gwBody(gwRequest(provider, Buffer.from(ts))).equals(g1));
      const e1 = gwRequest(provider, Buffer.from(t1)), e2 = gwRequest(provider, Buffer.from(JSON.stringify(m2)));
      const cm = T.gateway.canon.requestCommit || T.gateway.canon.commit;
      check('D5 gateway: one more char, another commit', !cm(Buffer.alloc(32), e1).equals(cm(Buffer.alloc(32), e2)));
    }
    const refused = throws(() => gwRequest(provider, Buffer.isBuffer(bad) ? bad : Buffer.from(bad)));
    check('D5 gateway refuses: ' + what, refused);
    // number edge lexemes: the reference refuses only integer lexemes that lose precision; record where the two disagree
    const lex = R.pick(['9007199254740992', '9007199254740993', '-9007199254740993', '9007199254740993.0', '9007199254740993e0', '1e400', '-0', '0.1', '1E2', '100000000000000000000']);
    const tx = `{"model":"m","n":${lex}}`;
    const rr = throws(() => K.canonicalRequest(provider, tx)), gr = throws(() => gwRequest(provider, Buffer.from(tx)));
    if (rr !== gr) observe(`number lexeme ${lex}: reference ${rr ? 'refuses' : 'accepts'}, gateway ${gr ? 'refuses' : 'accepts'}`);
    // the `__proto__` key must never vanish from a commit
    const pt = `{"model":"m","__proto__":{"x":1}}`;
    let pg = null; try { pg = gwBody(gwRequest(provider, Buffer.from(pt))).toString(); } catch { pg = 'refused'; }
    check('C5 gateway never drops a __proto__ key silently', pg === 'refused' || pg.includes('__proto__'), pg);
  }
}

/* ------------------------------------------------------------------ canonicalisation: streams */
function gwStream(provider, chunks) {
  const endpoint = provider === 'anthropic' ? 'anthropic.messages' : 'chat.completions';
  const a = T.gateway.canon.assembler(endpoint);
  const p = new T.gateway.sse.SseParser(ev => a.event(ev));
  for (const c of chunks) p.push(c);
  p.end();
  const fin = a.finish();
  return { body: Buffer.from(T.gateway.json.jcs(fin.body ?? null), 'utf8'), error: fin.error, incomplete: fin.incomplete };
}
async function sStream(R) {
  const provider = R.pick(['anthropic', 'openai']);
  const msg = provider === 'anthropic' ? G.anthropicMessage(R) : G.openaiCompletion(R);
  const events = provider === 'anthropic' ? G.anthropicEvents(R, msg) : G.openaiEvents(R, msg);
  const sse = G.sseBytes(R, events, { done: provider === 'openai', named: provider === 'anthropic' });
  const want = Buffer.from(K.jcs(JSON.parse(JSON.stringify(msg))), 'utf8');
  const ch1 = G.chunks(R, sse), ch2 = G.chunks(R, sse);
  const a1 = K.canonicalStream(provider, ch1), a2 = K.canonicalStream(provider, ch2);
  check('C2 any chunk split, one commit (reference)', a1.equals(a2));
  check('C2 stream assembles to the non-streaming body (reference)', a1.equals(want), () => `${a1.toString().slice(0, 160)}\n vs ${want.toString().slice(0, 160)}`);
  // re-framed (other line endings, spacing, comments) — same events, same commit
  const sse2 = G.sseBytes(R, events, { done: provider === 'openai', named: provider === 'anthropic' });
  check('C2 framing (CR/LF/CRLF, "data:" spacing, comments) not committed', K.canonicalStream(provider, G.chunks(R, sse2)).equals(a1));
  if (T.gateway) {
    let g1, g2, g3;
    try { g1 = gwStream(provider, ch1); g2 = gwStream(provider, ch2); g3 = gwStream(provider, G.chunks(R, sse2)); } catch (e) { check('D6 gateway assembles without throwing', false, e.message); return; }
    check('D6 gateway: any chunk split, one commit', g1.body.equals(g2.body) && g1.body.equals(g3.body), () => `${g1.body.toString().slice(0, 160)}\n vs ${g2.body.toString().slice(0, 160)}`);
    check('D6 gateway: stream = non-streaming body', g1.body.equals(want), () => `${g1.body.toString().slice(0, 200)}\n vs ${want.toString().slice(0, 200)}`);
    check('D6 gateway: complete stream not flagged incomplete/error', !g1.incomplete && g1.error === undefined, `incomplete ${g1.incomplete} error ${JSON.stringify(g1.error)}`);
    // the buffered path of the same body commits the same envelope body
    const buf = T.gateway.canon.responseEnvelopeBuffered(200, Buffer.from(JSON.stringify(msg)));
    check('D6 gateway: buffered body = assembled body', Buffer.from(T.gateway.json.jcs(buf.body ?? null), 'utf8').equals(g1.body));
    // a truncated stream must not commit like the complete one
    const cut = sse.subarray(0, R.range(1, sse.length - 2));
    const txt = sse.toString('latin1'), eol = txt.includes('\r\n') ? '\r\n' : txt.includes('\r') ? '\r' : '\n';
    const lastEventStart = txt.lastIndexOf(eol + eol, txt.length - 2 * eol.length - 1) + eol.length + 1; // every event before the terminal sentinel is dispatched
    try {
      const gt = gwStream(provider, G.chunks(R, cut));
      const same = gt.body.equals(g1.body) && !gt.incomplete && gt.error === undefined;
      if (cut.length >= lastEventStart) { if (same) observe(`gateway commits a ${provider} stream missing only its terminal sentinel as complete`); }
      else check('D6 gateway: truncated stream ≠ complete', !same, `cut ${cut.length}/${sse.length}`);
    } catch { observe('gateway throws on a truncated stream'); }
  }
}

/* ------------------------------------------------------------------ run */
const SUITES = { static: sStatic, codec: sCodec, merkle: sMerkle, consistency: sConsistency, epoch: sEpoch, faults: sFaults, walk: sWalk, life: sLife, token: sToken, canon: sCanon, stream: sStream };
const t0 = Date.now();
for (const [name, fn] of Object.entries(SUITES)) {
  if (ONLY_SUITE && ONLY_SUITE !== name) continue;
  const n = name === 'static' ? 1 : Math.max(1, Math.round(PLAN[name] * SCALE));
  const idx = ONLY_CASE ? [Number(ONLY_CASE)] : Array.from({ length: n }, (_, i) => i);
  const ts = Date.now(); let ran = 0;
  for (const i of idx) {
    cur = `${name}:${i}`;
    try { await fn(rng(`${SEED}:${name}:${i}`)); }
    catch (e) { if (ONLY_CASE) console.error(e.stack); check('X uncaught exception in ' + name, false, (e.stack || e.message).split('\n').slice(0, 6).join(' | ')); }
    ran++; out.cases++;
  }
  out.plan[name] = { cases: ran, ms: Date.now() - ts };
  console.log(`${name.padEnd(12)} ${String(ran).padStart(6)} cases  ${String(Date.now() - ts).padStart(6)} ms`);
}
out.ms = Date.now() - t0;
// failures already registered with an owner (audit AP-NN / fuzz FZ-NN, see reports/fuzz.md): reported, not counted as new
const KNOWN = {
  'D2 gateway decode/encode round trip': 'FZ-01 (U+FEFF dropped by TextDecoder)',
  'D2 sdk decode/encode round trip': 'FZ-01 (U+FEFF dropped by TextDecoder)',
  'D2 log decode/encode round trip': 'FZ-01 (U+FEFF dropped by TextDecoder)',
  'D3 gateway refuses: negative index': 'FZ-02 (gateway verifyProof takes index < 0)',
  'D1 log sample index = model (COSIGN-2)': 'FZ-09 (log/lib sampleIndex still COSIGN-1 after program f80f968)',
  'D3 program-js refuses: negative index': 'FZ-02 (program/lib/bytes.mjs rootFromProof takes index < 0; Rust u64 is safe)',
};
out.known = {};
for (const [k, v] of Object.entries(out.byInv)) if (v.failed && KNOWN[k] && !process.env.STRICT) { out.known[k] = { ...v, id: KNOWN[k] }; }
const failedInv = Object.entries(out.byInv).filter(([k, v]) => v.failed && !out.known[k]);
console.log(`\nseed ${SEED} · ${out.cases} cases · ${out.checks} checks · ${failedInv.length} invariants with failures · ${out.ms} ms`);
console.log('targets:', JSON.stringify(out.targets));
for (const [k, v] of failedInv) console.log(`  ✗ ${k}: ${v.failed}/${v.checks}  e.g. ${out.failures.find(f => f.inv === k)?.case} ${out.failures.find(f => f.inv === k)?.what.slice(0, 200)}`);
for (const [k, v] of Object.entries(out.known)) console.log(`  ~ known ${v.id}: ${k} ${v.failed}/${v.checks}`);
for (const [k, v] of Object.entries(out.observations)) console.log(`  · ${k}: ${v}`);
if (!ONLY_SUITE || process.env.WRITE) { fs.mkdirSync(path.join(FUZZ, 'results'), { recursive: true }); fs.writeFileSync(path.join(FUZZ, `results/props-${SEED}.json`), JSON.stringify(out, (k, v) => typeof v === 'bigint' ? String(v) : v, 1)); }
process.exit(failedInv.length ? 1 : 0);
