// Apostille on-chain fuzzer: a seeded random walk on the fuzz validator (zsh fuzz/chain/build.sh && zsh fuzz/chain/chain.sh), every
// accepted instruction mirrored in the JS model written from CONTRACT (fuzz/model/state.mjs), every account compared with the model
// after every step (lamports, tabs, pools, bonds, earnings, ring entries, verify return data), and hostile calls probed by simulation
// (a hole is recorded without breaking the run). Invariant ids are those of fuzz/INVARIANTS.md.
//   SEED=1 STEPS=150 node fuzz/chain/drive.mjs      → fuzz/results/drive-<seed>.json
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { rng, sha256 } from '../lib/rng.mjs';
import * as G from '../lib/gen.mjs';
import * as C from '../model/codec.mjs';
import * as M from '../model/merkle.mjs';
import { World } from '../model/state.mjs';
import { FUZZ, ROOT } from '../lib/targets.mjs';

const require = createRequire(path.join(ROOT, 'program/package.json'));
const anchor = require('@coral-xyz/anchor');
const { web3, BN } = anchor;
const { Keypair, PublicKey, SystemProgram, Transaction, ComputeBudgetProgram, Ed25519Program } = web3;
const S = process.env.FUZZ_SCRATCH || '/Users/artem/Desktop/sol/scratchpad/apostille-fuzz';
const RPC = process.env.FUZZ_RPC || 'http://127.0.0.1:48899';
const SEED = process.env.SEED || '1', STEPS = Number(process.env.STEPS || 150);
const R = rng(`drive:${SEED}`);
const idl = JSON.parse(fs.readFileSync(path.join(S, 'idl/apostille.json'), 'utf8'));
const conn = new web3.Connection(RPC, 'confirmed');
const admin = Keypair.fromSecretKey(Uint8Array.from(JSON.parse(fs.readFileSync(path.join(S, 'authority.json'), 'utf8'))));
const program = new anchor.Program(idl, new anchor.AnchorProvider(conn, new anchor.Wallet(admin), { commitment: 'confirmed' }));
const PIDK = program.programId, PID = PIDK.toBuffer();
const RAW = new anchor.BorshCoder(idl); // snake_case field names, as in the IDL
const IXS = new PublicKey('Sysvar1nstructions1111111111111111111111111');
const sleep = ms => new Promise(r => setTimeout(r, ms));
const big = x => BigInt(x.toString());
const u64 = n => { const b = Buffer.alloc(8); b.writeBigUInt64LE(BigInt(n)); return b; };
const pda = (...s) => PublicKey.findProgramAddressSync(s.map(x => (typeof x === 'string' ? Buffer.from(x) : x instanceof PublicKey ? x.toBuffer() : Buffer.from(x))), PIDK)[0];
const K = { config: pda('config'), pool: k => pda('pool', [k]), notary: key => pda('notary', key), witness: key => pda('witness', key), tab: (o, id) => pda('tab', o.toBuffer(), u64(id)), epoch: (key, n) => pda('epoch', key, u64(n)) };
const snapshot = fs.existsSync(path.join(FUZZ, 'results/snapshot.json')) ? JSON.parse(fs.readFileSync(path.join(FUZZ, 'results/snapshot.json'), 'utf8')) : null;
const out = { seed: SEED, steps: 0, started: new Date().toISOString(), snapshot, checks: 0, accepted: {}, refused: {}, probes: {}, unexpected: [], notes: [] };

function bad(inv, what) { out.unexpected.push({ step: out.steps, inv, what: String(what).slice(0, 600) }); console.log(`  ✗ ${inv}: ${String(what).slice(0, 300)}`); }
function check(inv, cond, what) { out.checks++; if (!cond) bad(inv, typeof what === 'function' ? what() : what); return !!cond; }
const note = s => { if (!out.notes.includes(s)) { out.notes.push(s); console.log('  · ' + s); } };

/* ------------------------------------------------------------------ sending */
let ctr = 0;
const errName = logs => { const l = (logs || []).find(x => x.includes('Error Code:')); if (l) return l.split('Error Code: ')[1].split('.')[0]; const e = (logs || []).find(x => /failed:|Error/.test(x)); return e ? e.slice(0, 120) : 'failed'; };
async function tx(ixs, signers, { simulate = false } = {}) {
  const t = new Transaction().add(ComputeBudgetProgram.setComputeUnitLimit({ units: 1_000_000 + (ctr++ % 10_000) }), ...ixs);
  t.feePayer = signers[0].publicKey;
  t.recentBlockhash = (await conn.getLatestBlockhash('confirmed')).blockhash;
  t.sign(...signers);
  if (simulate) {
    const r = await conn.simulateTransaction(t, undefined, true).catch(e => ({ value: { err: e.message, logs: [] } }));
    return { ok: !r.value.err, err: r.value.err ? errName(r.value.logs) : null, logs: r.value.logs, returnData: r.value.returnData };
  }
  try {
    const sig = await conn.sendRawTransaction(t.serialize(), { skipPreflight: true });
    const conf = await conn.confirmTransaction(sig, 'confirmed');
    const rpc = await fetch(conn.rpcEndpoint, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'getTransaction', params: [sig, { commitment: 'confirmed', maxSupportedTransactionVersion: 1, encoding: 'base64' }] }) }).then(r => r.json());
    const got = rpc.result;
    if (conf.value.err || got?.meta?.err) return { ok: false, err: errName(got?.meta?.logMessages), logs: got?.meta?.logMessages, slot: got?.slot };
    return { ok: true, slot: got.slot, logs: got.meta.logMessages };
  } catch (e) { return { ok: false, err: e.message.slice(0, 200) }; }
}
const ed = (pub, msg, sig) => Ed25519Program.createInstructionWithPublicKey({ publicKey: Uint8Array.from(pub), message: Uint8Array.from(msg), signature: Uint8Array.from(sig) });
const tally = (o, k) => { o[k] = (o[k] || 0) + 1; };
async function act(name, ixs, signers) { const r = await tx(ixs, signers); tally(r.ok ? out.accepted : out.refused, `${name}${r.ok ? '' : ': ' + r.err}`); return r; }
/** a hostile call that must be refused (simulation; nothing lands) */
async function probe(name, ixs, signers) {
  const r = await tx(ixs, signers, { simulate: true }); tally(out.probes, `${name}: ${r.ok ? 'WENT THROUGH' : r.err}`);
  check('P ' + name + ' refused', !r.ok, 'went through in simulation');
  return r;
}
async function airdrop(pk, sol) { const s = await conn.requestAirdrop(pk, sol * 1e9); await conn.confirmTransaction(s, 'confirmed'); }
async function waitSlot(target) { for (;;) { const s = await conn.getSlot('confirmed'); if (s >= target) return s; await sleep(150); } }
const rentCache = {}; const rent = async n => (rentCache[n] ??= BigInt(await conn.getMinimumBalanceForRentExemption(n)));
async function held(addr) { const i = await conn.getAccountInfo(addr, 'confirmed'); return i ? BigInt(i.lamports) - await rent(i.data.length) : null; }
const lamports = async addr => BigInt(await conn.getBalance(addr, 'confirmed'));

/* ------------------------------------------------------------------ setup */
const LAMPORTS = 1_000_000_000n;
const P = {
  feePerCall: new BN(50_000), opsBps: 5500, witnessBps: 1500, fidelityBps: 2000, treasuryBps: 1000, exemptQuota: 2000, holderMin: new BN(1_000_000),
  exemptSlots: new BN(400), daySlots: new BN(R.pick([60, 400])), minTabDeposit: new BN(1_000_000), maxTabDeposit: new BN((100n * LAMPORTS).toString()),
  maxSettle: new BN(R.pick([2_000_000, 5_000_000])), closeDelay: new BN(4), batchSlots: new BN(1), maxLeaves: 64, maxMergeSlots: new BN(30),
  cosignDelay: new BN(2), cosignWindow: new BN(14), cosignK: 3, witnessQuorum: 2, epochBatches: 4, measurementDelay: new BN(2), notaryDelay: new BN(2),
  vouchQuorum: 1, faultBps: 1000, faultCap: new BN((LAMPORTS / 10n).toString()), bondTarget: new BN((LAMPORTS / 10n).toString()), unbondSlots: new BN(2),
  witnessBond: new BN((LAMPORTS / 100n).toString()), witnessUnbond: new BN(2), vouchMinBond: new BN((LAMPORTS / 100n).toString()), vouchAge: new BN(0),
  vouchWeightCap: new BN((LAMPORTS / 100n).toString()), vouchQuorumBond: new BN((LAMPORTS / 100n).toString()),
};
const W = new World(PID, {
  feePerCall: 50_000n, maxSettle: big(P.maxSettle), daySlots: Number(P.daySlots), closeDelay: 4, batchSlots: 1, maxLeaves: 64, maxMergeSlots: 30, cosignDelay: 2, cosignWindow: 14,
  cosignK: 3, witnessQuorum: 2, epochBatches: 4, ring: 16, cring: 8, faultBps: 1000n, faultCap: LAMPORTS / 10n, bondTarget: LAMPORTS / 10n, witnessBond: LAMPORTS / 100n,
});
console.log(`drive seed ${SEED} · ${STEPS} steps · program ${PIDK.toBase58()} · snapshot ${snapshot?.binary?.sha256?.slice(0, 12)}`);
await airdrop(admin.publicKey, 500);
const PROGRAM_DATA = PublicKey.findProgramAddressSync([PIDK.toBuffer()], new PublicKey('BPFLoaderUpgradeab1e11111111111111111111111'))[0];
let r = await act('init_config', [await program.methods.initConfig().accountsPartial({ admin: admin.publicKey, config: K.config, witnessPool: K.pool(1), fidelity: K.pool(2), treasury: K.pool(3), programData: PROGRAM_DATA, systemProgram: SystemProgram.programId }).instruction()], [admin]);
if (!r.ok) throw Error('init_config ' + r.err);
r = await act('set_params', [await program.methods.setParams(P).accountsPartial({ admin: admin.publicKey, config: K.config }).instruction()], [admin]);
if (!r.ok) throw Error('set_params ' + r.err);
const cfg = async () => program.account.config.fetch(K.config, 'confirmed');
const conf0 = await cfg();
const dev = conf0.dev;
// pools hold rent at init: the model counts only what is above rent
const poolBase = {}; for (const k of [1, 2, 3]) poolBase[k] = await held(K.pool(k));
check('L0 pools start empty above rent', poolBase[1] === 0n && poolBase[2] === 0n && poolBase[3] === 0n, JSON.stringify(poolBase, (k, v) => String(v)));

// witnesses
const wits = [];
for (let i = 0; i < 4; i++) {
  const kp = Keypair.fromSeed(R.bytes(32)); await airdrop(kp.publicKey, 5);
  const bond = big(P.witnessBond) * BigInt(R.range(1, 3));
  r = await act('register_witness', [await program.methods.registerWitness(kp.publicKey, new BN(bond.toString())).accountsPartial({ key: kp.publicKey, config: K.config, witness: K.witness(kp.publicKey), systemProgram: SystemProgram.programId }).instruction()], [kp]);
  if (!r.ok) throw Error('register_witness ' + r.err);
  W.slot = r.slot; W.registerWitness(kp.publicKey.toBuffer(), bond);
  const acc = await program.account.witness.fetch(K.witness(kp.publicKey), 'confirmed');
  check('W0 witness index = registration order', acc.index === W.witnesses.get(kp.publicKey.toBuffer().toString('hex')).index, `${acc.index}`);
  wits.push(kp);
}
await probe('register_witness below witness_bond', [await program.methods.registerWitness(admin.publicKey, new BN(1)).accountsPartial({ key: admin.publicKey, config: K.config, witness: K.witness(admin.publicKey), systemProgram: SystemProgram.programId }).instruction()], [admin]);

// notaries (Grade B: no measurement, no vouches) with client-made BatchLog accounts
const CONTRACT_LOG = 8 + 64 + 16 * 96 + 8 * 120; // CONTRACT §1 quick build (ring entry 96 B since 67c97ae, cosign entry 120 B)
const notaries = [];
async function proposeNotary(size) {
  const key = C.keypair(R.bytes(32)), opsPayer = Keypair.fromSeed(R.bytes(32)), log = Keypair.fromSeed(R.bytes(32));
  await airdrop(opsPayer.publicKey, 1);
  const create = SystemProgram.createAccount({ fromPubkey: admin.publicKey, newAccountPubkey: log.publicKey, lamports: Number(await rent(size)), space: size, programId: PIDK });
  const ix = await program.methods.proposeNotary(new PublicKey(key.pub), 0, Array(32).fill(0), Array(32).fill(0), opsPayer.publicKey)
    .accountsPartial({ admin: admin.publicKey, config: K.config, notary: K.notary(key.pub), batchLog: log.publicKey, measurement: null, systemProgram: SystemProgram.programId }).instruction();
  const res = await act('propose_notary', [create, ix], [admin, log]);
  return { res, key, opsPayer, log: log.publicKey };
}
let logSize = CONTRACT_LOG;
for (let i = 0; i < 3; i++) {
  let n = await proposeNotary(logSize);
  if (!n.res.ok && i === 0) {
    const alt = 8 + 64 + 16 * 88 + 8 * 88;
    note(`FZ-06: propose_notary refused a BatchLog of the CONTRACT §1 size ${CONTRACT_LOG} B (${n.res.err}); trying ${alt} B (cosign entry 88 B in state.rs)`);
    logSize = alt; n = await proposeNotary(logSize);
  }
  if (!n.res.ok) throw Error('propose_notary ' + n.res.err);
  notaries.push(n);
}
await waitSlot((await conn.getSlot('confirmed')) + 3);
for (const n of notaries) {
  r = await act('activate_notary', [await program.methods.activateNotary().accountsPartial({ config: K.config, notary: K.notary(n.key.pub), measurement: null }).instruction()], [admin]);
  if (!r.ok) throw Error('activate_notary ' + r.err);
  W.slot = r.slot; W.addNotary(n.key.pub, 0, 0n); n.batches = []; n.epochBatches = 4;
}
// tab owners
const owners = []; for (let i = 0; i < 3; i++) { const kp = Keypair.fromSeed(R.bytes(32)); await airdrop(kp.publicKey, 20); owners.push(kp); }
const tabs = []; // { owner, id, modelId, addr }
let tabIds = 0;
const ext = { devIn: 0n };

/* ------------------------------------------------------------------ comparisons */
async function compareAll(where) {
  // tabs
  for (const t of tabs) {
    const mt = W.tabs.get(t.modelId);
    const h = await held(t.addr);
    if (mt.closed) { check('L1 closed tab account is gone', h === null, `${where}: tab ${t.id} still holds ${h}`); continue; }
    const a = await program.account.tab.fetch(t.addr, 'confirmed');
    check('L1 tab lamports = rent + deposit − settled (= model balance)', h === mt.balance && big(a.deposit) - big(a.settled) === mt.balance, () => `${where}: tab ${t.id} held ${h}, deposit−settled ${big(a.deposit) - big(a.settled)}, model ${mt.balance}`);
    check('S3 spent_today ≤ daily_cap', big(a.spentToday) <= big(a.dailyCap), `${where}: tab ${t.id}`);
    check('S2 settled = model', big(a.settled) === mt.settled, () => `${where}: tab ${t.id} settled ${a.settled}, model ${mt.settled}`);
  }
  // pools
  const pw = await held(K.pool(1)), pf = await held(K.pool(2)), pt = await held(K.pool(3));
  check('L1 witness pool = model', pw === W.pool.witness, () => `${where}: chain ${pw} model ${W.pool.witness}`);
  check('L1 Fidelity Fund = model', pf === W.pool.fidelity, () => `${where}: chain ${pf} model ${W.pool.fidelity}`);
  check('L1 treasury = model', pt === W.pool.treasury, () => `${where}: chain ${pt} model ${W.pool.treasury}`);
  const owed = big((await program.account.pool.fetch(K.pool(1), 'confirmed')).owed);
  check('L3 witness pool owed = model allocated ≤ pool', owed === W.witnessAllocated && owed <= pw, () => `${where}: owed ${owed} model ${W.witnessAllocated} pool ${pw}`);
  // notaries
  for (const n of notaries) {
    const a = await program.account.notary.fetch(K.notary(n.key.pub), 'confirmed'), mn = W.notary(n.key.pub);
    check('L5 notary bond = model', big(a.bond) === mn.bond, () => `${where}: bond ${a.bond} model ${mn.bond}`);
    check('L6 notary ops earnings = model', big(a.opsEarned) === mn.income, () => `${where}: ops_earned ${a.opsEarned} model ${mn.income}`);
    const h = await held(K.notary(n.key.pub));
    check('L5 notary lamports = rent + bond + ops earnings', h === big(a.bond) + big(a.opsEarned), () => `${where}: held ${h}, bond+earned ${big(a.bond) + big(a.opsEarned)}`);
    check('E0 next_seq = model', big(a.nextSeq) === mn.nextSeq, `${where}: ${a.nextSeq} vs ${mn.nextSeq}`);
    if (a.witnessAccrued !== undefined) check('L3 notary witness_accrued = model (AP-26)', big(a.witnessAccrued) === mn.witnessAccrued, () => `${where}: chain ${a.witnessAccrued} model ${mn.witnessAccrued}`);
    if (mn.faultSeq !== null) check('F3 fault_seq = model', big(a.faultSeq) === mn.faultSeq, `${where}: ${a.faultSeq} vs ${mn.faultSeq}`);
  }
  // witnesses
  for (const w of wits) {
    const a = await program.account.witness.fetch(K.witness(w.publicKey), 'confirmed'), mw = W.witnesses.get(w.publicKey.toBuffer().toString('hex'));
    check('L3 witness unclaimed earnings = model', big(a.earned) === mw.earned, () => `${where}: earned ${a.earned} model ${mw.earned}`);
    check('L5 witness bond = model (never slashed, AP-15)', big(a.bond) === mw.bond, `${where}`);
    const h = await held(K.witness(w.publicKey));
    check('L5 witness lamports = rent + bond', h === big(a.bond), () => `${where}: held ${h} bond ${a.bond}`);
  }
  for (const msg of W.invariants()) bad('model invariant', `${where}: ${msg}`);
}

/* ------------------------------------------------------------------ actions */
function receiptsFor(n, seq, size, now) {
  return Array.from({ length: size }, (_, i) => ({ ...G.receipt(R, { notary: n.key.pub, seq, index: i, afterSlot: BigInt(Math.max(0, now - R.int(20))) }), flags: R.int(8) & 0b111 | (R.bool(0.2) ? 64 : 0) }));
}
async function postBatch(n, { omit = null } = {}) {
  const mn = W.notary(n.key.pub); const seq = mn.nextSeq, now = await conn.getSlot('confirmed');
  const size = R.range(1, 9);
  const receipts = receiptsFor(n, seq, size, now), leaves = receipts.map(C.leaf);
  const promises = leaves.map((l, i) => ({ seq, index: i, leaf: l, issueSlot: BigInt(now), sig: C.sign(n.key, C.promiseMsg(PID, n.key.pub, seq, i, l, BigInt(now))) }));
  const tree = [...leaves]; if (omit !== null) tree[omit] = G.leafLike(R);
  const root = M.mth(tree);
  const fa = receipts.reduce((a, x) => (x.after_slot < a ? x.after_slot : a), receipts[0].after_slot), la = receipts.reduce((a, x) => (x.after_slot > a ? x.after_slot : a), 0n);
  const hm = C.headMsg(PID, n.key.pub, seq, size, root, fa, la);
  const ix = await program.methods.postBatch(new BN(seq.toString()), [...root], size, new BN(fa.toString()), new BN(la.toString()))
    .accountsPartial({ payer: admin.publicKey, config: K.config, notary: K.notary(n.key.pub), batchLog: n.log, instructions: IXS }).instruction();
  if (R.bool(0.15)) { const s2 = Buffer.from(C.sign(n.key, hm)); s2[R.int(64)] ^= 1; await probe('post_batch with a corrupted head signature', [ed(n.key.pub, hm, s2), ix], [admin]); }
  if (R.bool(0.1)) await probe('post_batch with a head for another root', [ed(n.key.pub, C.headMsg(PID, n.key.pub, seq, size, G.leafLike(R), fa, la), C.sign(n.key, C.headMsg(PID, n.key.pub, seq, size, G.leafLike(R), fa, la))), ix], [admin]);
  const res = await act('post_batch', [ed(n.key.pub, hm, C.sign(n.key, hm)), ix], [admin]);
  W.slot = res.slot ?? W.slot;
  const m = W.postBatch(n.key.pub, { seq, root, size, firstAfter: Number(fa), lastAfter: Number(la) });
  check('A post_batch accepted ⇔ model accepts', res.ok === m.ok, () => `chain ${res.ok ? 'ok' : res.err}, model ${m.ok ? 'ok' : m.err}`);
  if (res.ok && m.ok) n.batches.push({ seq, receipts, leaves, promises, tree, root, size, cosigners: [] });
  if (!res.ok && res.err === 'FoldFirst') return 'fold';
  return res.ok;
}
const SLOT_HASHES = new PublicKey('SysvarS1otHashes111111111111111111111111111');
/** CONTRACT §3: seed = the stored seed of the cosign entry, else the SlotHashes hash of the oldest slot ≥ posted_slot + cosign_delay */
async function seedFor(n, b) {
  const posted = BigInt(W.notary(n.key.pub).batches.get(b.seq).slot);
  const d = (await conn.getAccountInfo(n.log, 'confirmed')).data;
  const at = 72 + 16 * 96 + Number(b.seq % 8n) * 120;
  if (d.readBigUInt64LE(at) === b.seq && d.subarray(at + 88, at + 120).some(x => x)) return Buffer.from(d.subarray(at + 88, at + 120));
  const sh = (await conn.getAccountInfo(SLOT_HASHES, 'confirmed')).data, cnt = Number(sh.readBigUInt64LE(0));
  let best = null;
  for (let i = 0; i < cnt; i++) { const slot = sh.readBigUInt64LE(8 + i * 40); if (slot >= posted + 2n && (best === null || slot < best.slot)) best = { slot, hash: Buffer.from(sh.subarray(16 + i * 40, 48 + i * 40)) }; }
  return best ? best.hash : null;
}
async function cosign(n, b, w) {
  const seed = await seedFor(n, b);
  if (!seed) { tally(out.refused, 'cosign: no seed yet (model)'); return; }
  const idx = C.sampleIndex(seed, b.root, w.publicKey.toBuffer(), b.size);
  const receipt = C.encodeReceipt(b.receipts[idx]);
  const mk = async (rc, pr) => program.methods.cosign(new BN(b.seq.toString()), rc, pr.map(x => [...x]))
    .accountsPartial({ key: w.publicKey, config: K.config, witness: K.witness(w.publicKey), notary: K.notary(n.key.pub), batchLog: n.log, witnessPool: K.pool(1), slotHashes: SLOT_HASHES }).instruction();
  if (R.bool(0.15) && b.size > 1) { const j = (idx + 1) % b.size; await probe('cosign with a non-sample receipt', [await mk(C.encodeReceipt(b.receipts[j]), M.inclusionPath(j, b.tree))], [w]); }
  const res = await act('cosign', [await mk(receipt, M.inclusionPath(idx, b.tree))], [w]);
  W.slot = res.slot ?? W.slot;
  const m = W.cosign(n.key.pub, w.publicKey.toBuffer(), b.seq, b.tree[idx], M.inclusionPath(idx, b.tree), seed);
  check('A cosign accepted ⇔ model accepts', res.ok === m.ok, () => `chain ${res.ok ? 'ok' : res.err}, model ${m.ok ? 'ok' : m.err} (seq ${b.seq}, cosigns ${b.cosigners.length})`);
  if (res.ok && m.ok) b.cosigners.push(w.publicKey.toBuffer().toString('hex'));
}
async function verifyOne(n, b, k, { epoch = null } = {}) {
  const rc = b.receipts[k], bytes = C.encodeReceipt(rc), proof = M.inclusionPath(k, b.tree);
  const witnessAccs = b.cosigners.map(w => ({ pubkey: K.witness(new PublicKey(Buffer.from(w, 'hex'))), isSigner: false, isWritable: false }));
  let ep = null;
  if (epoch) { const onchain = W.notary(n.key.pub).batches.get(b.seq); ep = { batchSize: b.size, postedSlot: new BN(onchain.slot), cosigns: onchain.cosigns.length, signersHash: [...C.signersHash(onchain.cosigns.map(w => Buffer.from(w, 'hex')))], path: epoch.path.map(x => [...x]) }; }
  const ix = await program.methods.verify(bytes, proof.map(x => [...x]), ep).accountsPartial({ config: K.config, notary: K.notary(n.key.pub), batchLog: n.log, epoch: epoch ? K.epoch(n.key.pub, epoch.n) : null }).remainingAccounts(witnessAccs).instruction();
  const res = await tx([ix], [admin], { simulate: true });
  tally(out.verifies ||= {}, `${epoch ? 'epoch' : 'ring'}: ${res.ok ? 'ok' : res.err}`);
  // the program takes the ring when it still holds the batch (CONTRACT §2: one hop while the ring holds it), the epoch otherwise
  const viaEpoch = !!epoch && !W.ringHas(W.notary(n.key.pub), b.seq);
  const m = viaEpoch ? W.verifyEpoch(rc, proof, { seq: b.seq, root: b.root, size: b.size, slot: W.notary(n.key.pub).batches.get(b.seq).slot, cosigners: [...W.notary(n.key.pub).batches.get(b.seq).cosigns] }, epoch.path) : W.verify(rc, proof);
  check(`V verify ${epoch ? '(epoch)' : '(ring)'} accepted ⇔ model accepts`, res.ok === m.ok, () => `chain ${res.ok ? 'ok' : res.err}, model ${m.ok ? 'ok' : m.err} (seq ${b.seq} idx ${k})`);
  if (!(res.ok && m.ok)) return null;
  if (!res.returnData || res.returnData.programId !== PIDK.toBase58()) { bad('V return data', 'missing or from another program'); return null; }
  const d = RAW.types.decode('VerifyResult', Buffer.from(res.returnData.data[0], 'base64'));
  const md = m.data, hx = x => Buffer.from(x).toString('hex');
  const got = { leaf: hx(d.leaf), grade: d.grade, notary: hx(d.notary.toBuffer()), notary_faulted: d.notary_faulted, batch_seq: String(d.batch_seq), leaf_index: d.leaf_index, batch_size: d.batch_size,
    after_slot: String(d.after_slot), before_slot: String(d.before_slot), witnesses: d.witnesses, witnessed: d.witnessed, signers_hash: hx(d.signers_hash), signers_bond: String(d.signers_bond),
    model_requested_hash: hx(d.model_requested_hash), model_reported_hash: hx(d.model_reported_hash), request_commit: hx(d.request_commit), response_commit: hx(d.response_commit),
    usage_in: d.usage_in, usage_out: d.usage_out, tab: hx(d.tab.toBuffer()), flags: d.flags };
  for (const [k2, v] of Object.entries(got)) check(`V4 return data ${k2} = model`, String(v) === String(md[k2]), () => `${k2}: chain ${v}, model ${md[k2]} (seq ${b.seq}${epoch ? ', epoch' : ''})`);
  check('V via_epoch flag', d.via_epoch === viaEpoch, `${d.via_epoch}`);
  if (!viaEpoch && d.signers_known) check('V4 signers = model cosigner indexes', JSON.stringify(d.signers) === JSON.stringify(md.signers), () => `chain ${JSON.stringify(d.signers)} model ${JSON.stringify(md.signers)}`);
  return got;
}
async function settle(t, n) {
  const mt = W.tabs.get(t.modelId); const done = mt.meters.get(n.key.pub.toString('hex')) ?? 0n;
  const paid = done + R.pick([0n, 1n, 3n, 20n, 100n, 1000n]);
  const a = await program.account.tab.fetch(t.addr, 'confirmed');
  const tk = mt.tokens?.get(n.key.pub.toString('hex')) ?? { tin: 0n, tout: 0n };
  const gen = big(a.openedSlot), mr = R.bytes(32), ex = 0n, ti = tk.tin + BigInt(R.pick([0, 0, R.int(5000)])), to = tk.tout + BigInt(R.pick([0, R.int(5000)]));
  const msg = C.settleMsg(PID, t.addr.toBuffer(), gen, paid, ex, ti, to, mr);
  const ix = await program.methods.settle(new BN(paid.toString()), new BN(0), new BN(ti.toString()), new BN(to.toString()), [...mr])
    .accountsPartial({ config: K.config, notary: K.notary(n.key.pub), tab: t.addr, witnessPool: K.pool(1), fidelity: K.pool(2), treasury: K.pool(3), instructions: IXS }).instruction();
  if (R.bool(0.15)) await probe('settle signed for another generation', [ed(n.key.pub, C.settleMsg(PID, t.addr.toBuffer(), gen + 1n, paid + 5n, ex, ti, to, mr), C.sign(n.key, C.settleMsg(PID, t.addr.toBuffer(), gen + 1n, paid + 5n, ex, ti, to, mr))), ix], [admin]);
  const res = await act('settle', [ed(n.key.pub, msg, C.sign(n.key, msg)), ix], [admin]);
  W.slot = res.slot ?? W.slot;
  const m = W.settle(n.key.pub, t.modelId, paid, gen, { tin: ti, tout: to });
  check('A settle accepted ⇔ model accepts', res.ok === m.ok && (res.ok || res.err === m.err), () => `chain ${res.ok ? 'ok' : res.err}, model ${m.ok ? 'ok' : m.err}`);
}

/* ------------------------------------------------------------------ the walk */
let faults = 0;
for (let step = 0; step < STEPS; step++) {
  out.steps = step;
  if (fs.existsSync('/Users/artem/Desktop/sol/_x/flagship3/STOP')) { note('STOP file: halting'); break; }
  const live = notaries.filter(n => W.notary(n.key.pub).status === 'active');
  const n = live.length && R.bool(0.55) ? live[0] : R.pick(live.length ? live : notaries); // one busy notary wraps its ring (epoch path)
  const k = R.int(14);
  try {
    if (k <= 2 && live.length) {
      const pr = await postBatch(n);
      if (pr === 'fold') {
        const mn = W.notary(n.key.pub), e = (mn.nextSeq - 16n) / 4n;
        await waitSlot(Number(mn.batches.get(e * 4n + 3n).slot) + 16);
        const fr = await act('fold_epoch', [await program.methods.foldEpoch(new BN(e.toString())).accountsPartial({ payer: admin.publicKey, config: K.config, notary: K.notary(n.key.pub), batchLog: n.log, epoch: K.epoch(n.key.pub, e), systemProgram: SystemProgram.programId }).instruction()], [admin]);
        W.slot = fr.slot ?? W.slot; const fm = W.foldEpoch(n.key.pub, e);
        check('A fold_epoch accepted ⇔ model accepts', fr.ok === fm.ok, `chain ${fr.err}, model ${fm.err}`);
        if (fr.ok && fm.ok) {   // E1 on chain: a receipt of the folded epoch through the epoch path = through the ring (signers aside)
          const ep = mn.epochs.get(e);
          for (const b of n.batches.filter(x => x.seq / 4n === e).slice(0, 2)) {
            const k2 = R.int(b.size);
            const viaE = await verifyOne(n, b, k2, { epoch: { n: e, path: M.inclusionPath(Number(b.seq - ep.first), ep.leaves) } });
            const viaR = W.ringHas(mn, b.seq) ? await verifyOne(n, b, k2) : null;
            if (viaE && viaR) { const strip = d => JSON.stringify({ ...d, signers_bond: undefined }); check('E1 epoch proof = batch proof (on chain)', strip(viaE) === strip(viaR), () => JSON.stringify({ viaE, viaR })); }
          }
        }
      }
    } else if (k <= 4 && n.batches.length) {
      const b = R.pick(n.batches.slice(-6)); const w = R.pick(wits);
      if (!b.cosigners.includes(w.publicKey.toBuffer().toString('hex'))) await cosign(n, b, w);
    } else if (k === 5 && n.batches.length) {
      const b = R.pick(n.batches); await verifyOne(n, b, R.int(b.size));
      const mn = W.notary(n.key.pub), e = b.seq / 4n, ep = mn.epochs.get(e);
      if (ep) await verifyOne(n, b, R.int(b.size), { epoch: { n: e, path: M.inclusionPath(Number(b.seq - ep.first), ep.leaves) } });
    } else if (k <= 7) {
      if (!tabs.length || R.bool(0.3)) {
        const owner = R.pick(owners), id = tabIds++, dep = BigInt(R.range(1, 40)) * 1_000_000n, cap = BigInt(R.pick([100_000, 1_000_000, 50_000_000]));
        const res = await act('open_tab', [await program.methods.openTab(new BN(id), new BN(dep.toString()), [...sha256(R.bytes(32))], new BN(cap.toString()), 0).accountsPartial({ owner: owner.publicKey, config: K.config, tab: K.tab(owner.publicKey, id), systemProgram: SystemProgram.programId }).instruction()], [owner]);
        if (res.ok) { W.slot = res.slot; const m = W.openTab(owner.publicKey.toBase58(), dep, cap, 0); tabs.push({ owner, id, modelId: m.id, addr: K.tab(owner.publicKey, id) }); }
      } else if (live.length) { const t = R.pick(tabs.filter(t => !W.tabs.get(t.modelId).closed)) ; if (t) await settle(t, R.pick(live)); }
    } else if (k === 8 && tabs.length) {
      const t = R.pick(tabs), mt = W.tabs.get(t.modelId); if (mt.closed) continue;
      if (mt.closeAt === null) { const res = await act('request_close', [await program.methods.requestClose().accountsPartial({ owner: t.owner.publicKey, config: K.config, tab: t.addr }).instruction()], [t.owner]); if (res.ok) { W.slot = res.slot; W.requestClose(t.modelId, t.owner.publicKey.toBase58()); } }
      else {
        const before = await lamports(t.owner.publicKey), rentTab = BigInt((await conn.getAccountInfo(t.addr, 'confirmed')).lamports) - mt.balance;
        const res = await act('close_tab', [await program.methods.closeTab().accountsPartial({ config: K.config, tab: t.addr, owner: t.owner.publicKey }).instruction()], [admin]);
        W.slot = res.slot ?? W.slot; const m = W.closeTab(t.modelId);
        check('A close_tab accepted ⇔ model accepts', res.ok === m.ok, `chain ${res.err}, model ${m.err}`);
        if (res.ok) check('L1 close returns balance + rent to the owner', (await lamports(t.owner.publicKey)) - before === m.amount + rentTab, 'owner delta');
      }
    } else if (k === 9) {
      const w = R.pick(wits), mw = W.witnesses.get(w.publicKey.toBuffer().toString('hex'));
      const before = await lamports(w.publicKey);
      const res = await act('claim_witness', [await program.methods.claimWitness().accountsPartial({ key: w.publicKey, config: K.config, witness: K.witness(w.publicKey), owner: w.publicKey, witnessPool: K.pool(1) }).instruction()], [w]);
      W.slot = res.slot ?? W.slot; const m = W.claimWitness(w.publicKey.toBuffer());
      check('A claim_witness accepted ⇔ model accepts (nothing to claim refused)', res.ok === m.ok || (res.ok && mw.earned === 0n), `chain ${res.err}, model ${m.err}`);
      if (res.ok && m.ok) check('L1 claim pays exactly the earnings', (await lamports(w.publicKey)) - before + 5000n === m.amount, 'claim delta');
    } else if (k === 10) {
      const before = await lamports(dev);
      const res = await act('withdraw_treasury', [await program.methods.withdrawTreasury().accountsPartial({ admin: admin.publicKey, config: K.config, treasury: K.pool(3), dev }).instruction()], [admin]);
      W.slot = res.slot ?? W.slot;
      if (res.ok) { const amt = W.pool.treasury; if (amt > 0n) W.withdrawTreasury(amt); check('L1 treasury withdrawal pays the dev exactly the treasury', (await lamports(dev)) - before + (dev.equals(admin.publicKey) ? 5000n : 0n) === amt, 'dev delta'); }
    } else if (k === 11 && live.length) {
      const mn = W.notary(n.key.pub); if (mn.income === 0n) continue;
      const amt = R.big(1n, mn.income);
      const res = await act('draw_ops', [await program.methods.drawOps(new BN(amt.toString())).accountsPartial({ opsPayer: n.opsPayer.publicKey, config: K.config, notary: K.notary(n.key.pub) }).instruction()], [n.opsPayer]);
      W.slot = res.slot ?? W.slot; const m = W.drawOps(n.key.pub, amt);
      check('A draw_ops accepted ⇔ model accepts', res.ok === m.ok, `chain ${res.err}, model ${m.err}`);
      await probe('draw_ops above the notary earnings', [await program.methods.drawOps(new BN((W.notary(n.key.pub).income + 1n).toString())).accountsPartial({ opsPayer: n.opsPayer.publicKey, config: K.config, notary: K.notary(n.key.pub) }).instruction()], [n.opsPayer]);
    } else if (k === 12 && n.batches.length) {
      // hostile fault proofs against an honest notary: all refused (F1)
      const b = R.pick(n.batches), i = R.int(b.size), p = b.promises[i];
      const acc = { prover: admin.publicKey, recipient: admin.publicKey, config: K.config, notary: K.notary(n.key.pub), batchLog: n.log, fidelity: K.pool(2), instructions: IXS, epoch: null };
      const pm = C.promiseMsg(PID, n.key.pub, p.seq, p.index, p.leaf, p.issueSlot);
      await probe('F1 omission with the true leaf', [ed(n.key.pub, pm, p.sig), await program.methods.proveOmission(new BN(b.seq.toString()), i, [...p.leaf], new BN(p.issueSlot.toString()), [...p.leaf], M.inclusionPath(i, b.tree).map(x => [...x]), null).accountsPartial(acc).instruction()], [admin]);
      if (b.size > 1) { const j = (i + 1) % b.size; await probe('F1 omission with a neighbour leaf and its proof', [ed(n.key.pub, pm, p.sig), await program.methods.proveOmission(new BN(b.seq.toString()), i, [...p.leaf], new BN(p.issueSlot.toString()), [...b.tree[j]], M.inclusionPath(j, b.tree).map(x => [...x]), null).accountsPartial(acc).instruction()], [admin]); }
      await probe('F1 late on a batch posted in time', [ed(n.key.pub, pm, p.sig), await program.methods.proveLate(new BN(b.seq.toString()), i, [...p.leaf], new BN(p.issueSlot.toString()), null).accountsPartial(acc).instruction()], [admin]);
      const hm = C.headMsg(PID, n.key.pub, b.seq, b.size, b.root, 0n, 0n);
      const head = { size: b.size, root: [...b.root], firstAfterSlot: new BN(0), lastAfterSlot: new BN(0) };
      await probe('F1 equivocation: a head matching the chain', [ed(n.key.pub, hm, C.sign(n.key, hm)), await program.methods.proveEquivocation(new BN(b.seq.toString()), head, null, null).accountsPartial(acc).instruction()], [admin]);
      const hm2 = C.headMsg(PID, n.key.pub, b.seq, b.size, b.root, 1n, 2n);
      await probe('F1 equivocation: heads differing only in the after range', [ed(n.key.pub, hm, C.sign(n.key, hm)), ed(n.key.pub, hm2, C.sign(n.key, hm2)), await program.methods.proveEquivocation(new BN(b.seq.toString()), head, { ...head, firstAfterSlot: new BN(1), lastAfterSlot: new BN(2) }, null).accountsPartial(acc).instruction()], [admin]);
      const other = R.bytes(32), hmo = C.headMsg(other, n.key.pub, b.seq, b.size, G.leafLike(R), 0n, 0n);
      await probe('F1 equivocation: a head signed for another program', [ed(n.key.pub, hmo, C.sign(n.key, hmo)), await program.methods.proveEquivocation(new BN(b.seq.toString()), { ...head, root: [...hmo.subarray(92, 124)] }, null, null).accountsPartial(acc).instruction()], [admin]);
    } else if (k === 13 && live.length > 1 && faults < 2 && step > STEPS / 3) {
      // a real fault on one notary (alternating kinds); the bounty and the forfeit must match the model exactly
      faults++;
      const kind = faults === 1 ? R.pick(['equivocation', 'omission']) : 'late';
      const acc = { prover: admin.publicKey, recipient: owners[0].publicKey, config: K.config, notary: K.notary(n.key.pub), batchLog: n.log, fidelity: K.pool(2), instructions: IXS, epoch: null };
      const mn = W.notary(n.key.pub), fundBefore = W.pool.fidelity, recBefore = await lamports(owners[0].publicKey);
      let ixs, model;
      if (kind === 'equivocation') {
        const seq = mn.nextSeq + 2n, h1 = C.headMsg(PID, n.key.pub, seq, 3, G.leafLike(R), 0n, 0n), h2 = C.headMsg(PID, n.key.pub, seq, 3, G.leafLike(R), 0n, 0n);
        const H = m => ({ size: 3, root: [...m.subarray(92, 124)], firstAfterSlot: new BN(0), lastAfterSlot: new BN(0) });
        ixs = [ed(n.key.pub, h1, C.sign(n.key, h1)), ed(n.key.pub, h2, C.sign(n.key, h2)), await program.methods.proveEquivocation(new BN(seq.toString()), H(h1), H(h2), null).accountsPartial(acc).instruction()];
        model = () => W.proveEquivocation(n.key.pub, { programId: PID, notary: n.key.pub, seq, size: 3, root: h1.subarray(92, 124) }, C.sign(n.key, h1), { programId: PID, notary: n.key.pub, seq, size: 3, root: h2.subarray(92, 124) }, C.sign(n.key, h2));
      } else if (kind === 'omission') {
        const pr = await postBatch(n, { omit: 0 }); if (pr !== true) continue;
        const b = n.batches[n.batches.length - 1], p = b.promises[0], pm = C.promiseMsg(PID, n.key.pub, p.seq, 0, p.leaf, p.issueSlot);
        ixs = [ed(n.key.pub, pm, p.sig), await program.methods.proveOmission(new BN(b.seq.toString()), 0, [...p.leaf], new BN(p.issueSlot.toString()), [...b.tree[0]], M.inclusionPath(0, b.tree).map(x => [...x]), null).accountsPartial(acc).instruction()];
        model = () => W.proveOmission(n.key.pub, p, p.sig, { leaf: b.tree[0], proof: M.inclusionPath(0, b.tree) });
      } else {
        const seq = mn.nextSeq + 1n, issue = BigInt(await conn.getSlot('confirmed')), leaf = G.leafLike(R), pm = C.promiseMsg(PID, n.key.pub, seq, 0, leaf, issue), sig = C.sign(n.key, pm);
        const mk = async () => [ed(n.key.pub, pm, sig), await program.methods.proveLate(new BN(seq.toString()), 0, [...leaf], new BN(issue.toString()), null).accountsPartial(acc).instruction()];
        await probe('F1 late before max_merge_slots', await mk(), [admin]);
        await waitSlot(Number(issue) + 32);
        ixs = await mk(); model = () => W.proveLate(n.key.pub, { seq, index: 0, leaf, issueSlot: issue }, sig);
      }
      const res = await act('prove_' + kind, ixs, [admin]);
      W.slot = res.slot ?? W.slot; const m = model();
      check(`F4 ${kind}: accepted ⇔ model accepts`, res.ok === m.ok, () => `chain ${res.ok ? 'ok' : res.err}, model ${m.ok ? 'ok' : m.err}`);
      if (res.ok && m.ok) {
        const got = (await lamports(owners[0].publicKey)) - recBefore;
        check('F5 bounty paid = model min(cap, fund_before·bps, forfeited)', got === m.bounty, () => `chain ${got}, model ${m.bounty} (forfeited ${m.forfeited}, fund ${fundBefore})`);
        check('F6 fund never shrinks on a fault (AP-14)', (await held(K.pool(2))) >= fundBefore, 'fund shrank');
        await probe('F2 the same proof again', ixs, [admin]);
        const b = n.batches[n.batches.length - 1];
        if (b) await verifyOne(n, b, 0);
      }
    }
  } catch (e) { bad('X exception', (e.stack || e.message).split('\n').slice(0, 3).join(' | ')); }
  if (step % 10 === 9 || step === STEPS - 1) await compareAll(`step ${step}`);
}
await compareAll('end');
out.finished = new Date().toISOString();
fs.mkdirSync(path.join(FUZZ, 'results'), { recursive: true });
fs.writeFileSync(path.join(FUZZ, `results/drive-${SEED}.json`), JSON.stringify(out, (k, v) => typeof v === 'bigint' ? String(v) : v, 1));
console.log(`\ndrive seed ${SEED} · ${out.steps + 1} steps · ${out.checks} checks · ${out.unexpected.length} unexpected`);
console.log('accepted', JSON.stringify(out.accepted)); console.log('refused', JSON.stringify(out.refused)); console.log('probes', JSON.stringify(out.probes)); console.log('verifies', JSON.stringify(out.verifies));
process.exit(out.unexpected.length ? 1 : 0);
