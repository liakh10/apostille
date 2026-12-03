// Apostille on-chain fuzzer, round 2: the paths round 1 left out, on the program's final build (fuzz/chain/build.sh snapshot):
// grade A notaries (measurements with their notice, witness vouches with bond and age thresholds, quorum weight, the genesis rule),
// retire and the notary bond back after unbond_slots, bond accrual from settles and ops draws, witness leave and the witness bond back
// after witness_unbond, the holder exemption (refresh_exempt, exempt settles, the per-owner daily quota, one bag moved between wallets:
// AP-13 disclosed), faults on retired and proposed notaries (Fidelity Fund never shrinks), the example consumer's CPI bounty, devx's
// examples (treasury, resolver) and the one-run wind-down (program/wind-down.mjs, the product script) from the state the walk left:
// every lamport back to whom it belongs, no program account left. Every accepted instruction is mirrored in the model written from
// CONTRACT (fuzz/model/life.mjs), every account compared with it.
//   MODE=walk SEED=1 STEPS=260 node fuzz/chain/drive2.mjs      a long walk, then the wind-down      → fuzz/results/drive2-walk-<seed>.json
//   MODE=mid  SEED=3 WORLDS=5 node fuzz/chain/drive2.mjs       5 worlds: a short random walk each, then the wind-down
//   MODE=hostile node fuzz/chain/drive2.mjs                    witness owners that cannot take lamports (FZ-11, refused now) and
//                                                              recipients made hostile after registering (executable, reassigned), then the wind-down
// Round 3 (program 225f007 = HEAD's Rust, audit 2 fixes): the cluster domain in every signed message, init_config(domain), the
// owner-signed refresh_exempt, exempt calls dropped never blocking, free_meter, the retired settle window (witness share to the
// treasury), witness owners must be wallets (FZ-11), vouches only by witnesses registered before the proposal (FZ-14), activated-only
// settle/draw (FZ-12); reserve (A2-04/16) and the A2-18 free-batch spacing switch on when the deployed IDL has them.
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { rng, sha256 } from '../lib/rng.mjs';
import * as G from '../lib/gen.mjs';
import * as C from '../model/codec.mjs';
import * as M from '../model/merkle.mjs';
import { Life } from '../model/life.mjs';
import { FUZZ, ROOT } from '../lib/targets.mjs';

const require = createRequire(path.join(ROOT, 'program/package.json'));
const anchor = require('@coral-xyz/anchor');
const spl = require('@solana/spl-token');
const { web3, BN } = anchor;
const { Keypair, PublicKey, SystemProgram, Transaction, ComputeBudgetProgram, Ed25519Program } = web3;
const S = process.env.FUZZ_SCRATCH || '/Users/artem/Desktop/sol/scratchpad/apostille-fuzz';
const RPC = process.env.FUZZ_RPC || 'http://127.0.0.1:48899';
const MODE = process.env.MODE || 'walk', SEED = process.env.SEED || '1', STEPS = Number(process.env.STEPS || 260), WORLDS = Number(process.env.WORLDS || 5);
const R0 = rng(`drive2:${MODE}:${SEED}`);
const idl = JSON.parse(fs.readFileSync(path.join(S, 'idl/apostille.json'), 'utf8'));
const conn = new web3.Connection(RPC, 'confirmed');
const admin = Keypair.fromSecretKey(Uint8Array.from(JSON.parse(fs.readFileSync(path.join(S, 'authority.json'), 'utf8'))));
const provider = new anchor.AnchorProvider(conn, new anchor.Wallet(admin), { commitment: 'confirmed' });
const program = new anchor.Program(idl, provider);
const PIDK = program.programId, PID = PIDK.toBuffer();
const RAW = new anchor.BorshCoder(idl);
const loadP = file => { try { return new anchor.Program(JSON.parse(fs.readFileSync(file, 'utf8')), provider); } catch { return null; } };
const consumer = loadP(path.join(S, 'idl/consumer.json'));
const treasuryP = loadP(path.join(ROOT, 'examples/target/idl/treasury.json'));
const resolverP = loadP(path.join(ROOT, 'examples/target/idl/resolver.json'));
const IXS = new PublicKey('Sysvar1nstructions1111111111111111111111111');
const SLOT_HASHES = new PublicKey('SysvarS1otHashes111111111111111111111111111');
const sleep = ms => new Promise(r => setTimeout(r, ms));
const big = x => BigInt(x.toString());
const u64 = n => { const b = Buffer.alloc(8); b.writeBigUInt64LE(BigInt(n)); return b; };
const hx = x => Buffer.from(x).toString('hex');
const pdaOf = (pid, ...s) => PublicKey.findProgramAddressSync(s.map(x => (typeof x === 'string' ? Buffer.from(x) : x instanceof PublicKey ? x.toBuffer() : Buffer.from(x))), pid)[0];
const pda = (...s) => pdaOf(PIDK, ...s);
const K = { config: pda('config'), pool: k => pda('pool', [k]), notary: key => pda('notary', key), witness: key => pda('witness', key), tab: (o, id) => pda('tab', o.toBuffer(), u64(id)),
  epoch: (key, n) => pda('epoch', key, u64(n)), measurement: d => pda('measurement', d), holder: o => pda('holder', o.toBuffer()) };
const LOG_SPACE = 8 + 64 + 16 * 96 + 8 * 120;   // CONTRACT §1, quick build (RING 16, CRING 8)
// what the deployed build has (its own IDL from the snapshot build): the allowance and the free-batch rule land after 225f007
const HAS = { reserve: idl.instructions.some(i => i.name === 'reserve'), freeBatch: idl.errors.some(e => e.name === 'FreeBatchTooSoon'),
  budget: !!idl.types.find(t => t.name === 'VerifyResult')?.type.fields.some(f => f.name === 'witness_budget'),
  iface: idl.instructions.some(i => i.name === 'notary_status') };   // the frozen external interface (bb32e86): VerifyResult v2, NotaryStatus v1
if (HAS.iface) HAS.budget = true;
let DOMAIN = null;   // CONTRACT §3 v2: Config.domain = this cluster's genesis hash (read at start)
const snapshot = fs.existsSync(path.join(FUZZ, 'results/snapshot.json')) ? JSON.parse(fs.readFileSync(path.join(FUZZ, 'results/snapshot.json'), 'utf8')) : null;
const out = { mode: MODE, seed: SEED, started: new Date().toISOString(), snapshot, has: HAS, programs: { consumer: !!consumer, treasury: !!treasuryP, resolver: !!resolverP },
  worlds: [], checks: 0, accepted: {}, refused: {}, probes: {}, mismatch: {}, unexpected: [], notes: [], findings: {} };
let world = '', step = 0;
function bad(inv, what) { out.unexpected.push({ world, step, inv, what: String(what).slice(0, 700) }); console.log(`  ✗ [${world} ${step}] ${inv}: ${String(what).slice(0, 300)}`); }
function check(inv, cond, what) { out.checks++; if (!cond) bad(inv, typeof what === 'function' ? what() : what); return !!cond; }
const note = s => { if (!out.notes.includes(s)) { out.notes.push(s); console.log('  · ' + s); } };
const tally = (o, k) => { o[k] = (o[k] || 0) + 1; };
/** a divergence the report names as a finding (FZ id assigned in reports/fuzz.md); counted, the run goes on */
function finding(id, what) { const f = (out.findings[id] ||= { count: 0, first: null }); f.count++; f.first ||= { world, step, what: String(what).slice(0, 600) }; if (f.count === 1) console.log(`  ! ${id}: ${String(what).slice(0, 300)}`); }

/* ------------------------------------------------------------------ sending */
let ctr = 0;
const errName = logs => { const l = (logs || []).find(x => x.includes('Error Code:')); if (l) return l.split('Error Code: ')[1].split('.')[0]; const e = (logs || []).find(x => /failed:|Error|error/.test(x)); return e ? e.replace(/^Program \w+ /, '').slice(0, 120) : 'failed'; };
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
    if (conf.value.err || got?.meta?.err) return { ok: false, err: errName(got?.meta?.logMessages), logs: got?.meta?.logMessages, slot: got?.slot, fee: BigInt(got?.meta?.fee ?? 0), sig };
    return { ok: true, slot: got.slot, logs: got.meta.logMessages, fee: BigInt(got.meta.fee), sig };
  } catch (e) { return { ok: false, err: String(e.message).slice(0, 200) }; }
}
const ed = (pub, msg, sig) => Ed25519Program.createInstructionWithPublicKey({ publicKey: Uint8Array.from(pub), message: Uint8Array.from(msg), signature: Uint8Array.from(sig) });
async function act(name, ixs, signers) { const r = await tx(ixs, signers); tally(r.ok ? out.accepted : out.refused, `${name}${r.ok ? '' : ': ' + r.err}`); return r; }
async function probe(name, ixs, signers) {
  const r = await tx(ixs, signers, { simulate: true }); tally(out.probes, `${name}: ${r.ok ? 'WENT THROUGH' : r.err}`);
  check('P ' + name + ' refused', !r.ok, 'went through in simulation');
  return r;
}
/** the chain and the model agree on acceptance; the error pair is tallied */
function agree(inv, res, m, ctx = '') {
  if (!(res.ok && m.ok)) tally(out.mismatch, `${inv.replace(/^A /, '')}: chain ${res.ok ? 'ok' : res.err} / model ${m.ok ? 'ok' : m.err}`);
  return check(inv, res.ok === m.ok, () => `chain ${res.ok ? 'ok' : res.err}, model ${m.ok ? 'ok' : m.err}${ctx ? ' · ' + ctx : ''}`);
}
async function airdrop(pk, sol) { const s = await conn.requestAirdrop(pk, Math.round(sol * 1e9)); await conn.confirmTransaction(s, 'confirmed'); }
async function waitSlot(target) { for (;;) { const s = await conn.getSlot('confirmed'); if (s >= target) return s; await sleep(150); } }
const rentCache = {}; const rent = async n => (rentCache[n] ??= BigInt(await conn.getMinimumBalanceForRentExemption(n)));
async function held(addr) { const i = await conn.getAccountInfo(addr, 'confirmed'); return i ? BigInt(i.lamports) - await rent(i.data.length) : null; }
const lamports = async addr => BigInt(await conn.getBalance(addr, 'confirmed'));
const slotNow = async () => conn.getSlot('confirmed');

/* ------------------------------------------------------------------ params (quick windows; CONTRACT §2 caps hold) */
const LAMPORTS = 1_000_000_000n;
const P = {
  feePerCall: new BN(1_000_000), opsBps: 5500, witnessBps: 1500, fidelityBps: 2000, treasuryBps: 1000, exemptQuota: 6, holderMin: new BN(1000),
  exemptSlots: new BN(20), daySlots: new BN(60), minTabDeposit: new BN(1_000_000), maxTabDeposit: new BN((2n * LAMPORTS).toString()),
  maxSettle: new BN(30_000_000), closeDelay: new BN(4), batchSlots: new BN(1), maxLeaves: 64, maxMergeSlots: new BN(30),
  cosignDelay: new BN(2), cosignWindow: new BN(14), cosignK: 3, witnessQuorum: 2, epochBatches: 4, measurementDelay: new BN(8), notaryDelay: new BN(4),
  vouchQuorum: 2, faultBps: 1000, faultCap: new BN((LAMPORTS / 10n).toString()), bondTarget: new BN((LAMPORTS / 10n).toString()), unbondSlots: new BN(12),
  witnessBond: new BN((LAMPORTS / 100n).toString()), witnessUnbond: new BN(8), vouchMinBond: new BN((LAMPORTS / 50n).toString()), vouchAge: new BN(25),
  vouchWeightCap: new BN(30_000_000), vouchQuorumBond: new BN(50_000_000), retireSettleSlots: new BN(20),
};
if (HAS.freeBatch) P.batchSlots = new BN(6);   // A2-18: zero-budget batches at most one per 3 slots
const MP = { feePerCall: 1_000_000n, maxSettle: 30_000_000n, daySlots: 60, closeDelay: 4, batchSlots: 1, maxLeaves: 64, maxMergeSlots: 30, cosignDelay: 2, cosignWindow: 14,
  cosignK: 3, witnessQuorum: 2, epochBatches: 4, ring: 16, cring: 8, faultBps: 1000n, faultCap: LAMPORTS / 10n, bondTarget: LAMPORTS / 10n, witnessBond: LAMPORTS / 100n,
  measurementDelay: 8, notaryDelay: 4, unbondSlots: 12, witnessUnbond: 8, vouchQuorum: 2, vouchMinBond: LAMPORTS / 50n, vouchAge: 25, vouchWeightCap: 30_000_000n,
  vouchQuorumBond: 50_000_000n, exemptQuota: 6, exemptSlots: 20, holderMin: 1000n, minTabDeposit: 1_000_000n, maxTabDeposit: 2n * LAMPORTS,
  retireSettleSlots: 20, reservations: HAS.reserve, freeBatchSpacing: HAS.freeBatch, verifyBudget: HAS.budget };
if (HAS.freeBatch) MP.batchSlots = 6;
const DEC = 6, WHOLE = 10n ** BigInt(DEC);
const PROGRAM_DATA = PublicKey.findProgramAddressSync([PIDK.toBuffer()], new PublicKey('BPFLoaderUpgradeab1e11111111111111111111111'))[0];
const STATUS = ['proposed', 'active', 'retired', 'faulted'];

/* ------------------------------------------------------------------ a world: config, mint, witnesses, notaries, owners */
async function initWorld(R, tag) {
  world = tag; step = 0;
  const X = { R, tag, wits: [], notaries: [], owners: [], tabs: [], meas: [], bounties: 0, treas: [], quests: [], stats: {} };
  const w0 = await conn.getAccountInfo(K.config);
  if (w0) throw Error('config exists: the previous world was not closed');
  let r = await act('init_config', [await program.methods.initConfig([...DOMAIN]).accountsPartial({ admin: admin.publicKey, config: K.config, witnessPool: K.pool(1), fidelity: K.pool(2), treasury: K.pool(3), programData: PROGRAM_DATA, systemProgram: SystemProgram.programId }).instruction()], [admin]);
  if (!r.ok) throw Error('init_config ' + r.err);
  r = await act('set_params', [await program.methods.setParams(P).accountsPartial({ admin: admin.publicKey, config: K.config }).instruction()], [admin]);
  if (!r.ok) throw Error('set_params ' + r.err);
  X.dev = Keypair.fromSeed(R.bytes(32)).publicKey;   // the dev is not the admin: what close_config sends it is exact (it pays no fee)
  r = await act('set_dev', [await program.methods.setDev(X.dev).accountsPartial({ admin: admin.publicKey, config: K.config }).instruction()], [admin]);
  if (!r.ok) throw Error('set_dev ' + r.err);
  const W = X.W = new Life(PID, { ...MP, domain: DOMAIN });
  W.slot = r.slot;
  const cfg = await program.account.config.fetch(K.config, 'confirmed');
  check('A2-09 Config.domain = this cluster\'s genesis hash', Buffer.from(cfg.domain).equals(DOMAIN), hx(cfg.domain));
  for (const k of [1, 2, 3]) check('L0 pools start empty above rent', (await held(K.pool(k))) === 0n, `pool ${k}`);
  // the root mint ($APOSTILLE stand-in) and a look-alike mint
  X.mint = await spl.createMint(conn, admin, admin.publicKey, null, DEC, (R.bytes(32), Keypair.generate()), { commitment: 'confirmed' });
  X.fake = await spl.createMint(conn, admin, admin.publicKey, null, DEC, (R.bytes(32), Keypair.generate()), { commitment: 'confirmed' });
  r = await act('set_root_mint', [await program.methods.setRootMint().accountsPartial({ admin: admin.publicKey, config: K.config, mint: X.mint }).instruction()], [admin]);
  if (!r.ok) throw Error('set_root_mint ' + r.err);
  W.rootMint = true;
  X.cranker = Keypair.fromSeed(R.bytes(32)); await airdrop(X.cranker.publicKey, 20);
  // tab owners with token accounts: one holds a bag, one below holder_min, one none; each also gets a look-alike bag
  for (let i = 0; i < 4; i++) {
    const kp = Keypair.fromSeed(R.bytes(32)); await airdrop(kp.publicKey, 40);
    const ata = (await spl.getOrCreateAssociatedTokenAccount(conn, admin, X.mint, kp.publicKey, false, 'confirmed')).address;
    const fata = (await spl.getOrCreateAssociatedTokenAccount(conn, admin, X.fake, kp.publicKey, false, 'confirmed')).address;
    const whole = [1500n, 400n, 0n, 1000n][i];
    if (whole) await spl.mintTo(conn, admin, X.mint, ata, admin, whole * WHOLE, [], { commitment: 'confirmed' });
    await spl.mintTo(conn, admin, X.fake, fata, admin, 5000n * WHOLE, [], { commitment: 'confirmed' });
    X.owners.push({ kp, ata, fata, key: kp.publicKey.toBase58() });
  }
  for (let i = 0; i < 5; i++) await registerWitness(X, { bond: R.pick([10_000_000n, 20_000_000n, 25_000_000n, 40_000_000n]) });
  // genesis witness: the first one (the admin names it)
  await setGenesis(X, X.wits[0]);
  // the busy grade B notary, proposed then activated after notary_delay
  const nb = await proposeNotary(X, 0), nb2 = await proposeNotary(X, 0);
  await waitSlot(W.slot + MP.notaryDelay + 1);
  await activateNotary(X, nb); await activateNotary(X, nb2);
  X.busy = [nb, nb2];   // never faulted or retired by the walk: they keep settling (bond accrual, ops draws, witness pay)
  // a measurement for grade A candidates (notice running)
  await proposeMeasurement(X);
  return X;
}

/* ------------------------------------------------------------------ governance and lives */
async function proposeMeasurement(X) {
  const { W, R } = X; const digest = R.bytes(32);
  const ix = await program.methods.proposeMeasurement([...digest], 1, [...R.bytes(20)], [...R.bytes(32)]).accountsPartial({ admin: admin.publicKey, config: K.config, measurement: K.measurement(digest), systemProgram: SystemProgram.programId }).instruction();
  const res = await act('propose_measurement', [ix], [admin]); W.slot = res.slot ?? W.slot;
  agree('A propose_measurement', res, W.proposeMeasurement(digest));
  if (res.ok) X.meas.push({ digest });
}
async function measurementLife(X) {
  const { W, R } = X;
  if (!X.meas.length || R.bool(0.2)) return proposeMeasurement(X);
  const m = R.pick(X.meas);
  if (R.bool(0.8)) {
    const res = await act('activate_measurement', [await program.methods.activateMeasurement().accountsPartial({ measurement: K.measurement(m.digest) }).instruction()], [X.cranker]);
    W.slot = res.slot ?? W.slot; agree('A activate_measurement (notice)', res, W.activateMeasurement(m.digest));
  } else {
    const res = await act('retire_measurement', [await program.methods.retireMeasurement().accountsPartial({ admin: admin.publicKey, config: K.config, measurement: K.measurement(m.digest) }).instruction()], [admin]);
    W.slot = res.slot ?? W.slot; agree('A retire_measurement', res, W.retireMeasurement(m.digest));
  }
}
async function proposeNotary(X, grade, digest = null) {
  const { W, R } = X;
  const key = C.keypair(R.bytes(32)), opsPayer = Keypair.fromSeed(R.bytes(32)), log = Keypair.fromSeed(R.bytes(32));
  await airdrop(opsPayer.publicKey, 1);
  const create = SystemProgram.createAccount({ fromPubkey: admin.publicKey, newAccountPubkey: log.publicKey, lamports: Number(await rent(LOG_SPACE)), space: LOG_SPACE, programId: PIDK });
  const ix = await program.methods.proposeNotary(new PublicKey(key.pub), grade, [...(digest || Buffer.alloc(32))], [...R.bytes(32)], opsPayer.publicKey)
    .accountsPartial({ admin: admin.publicKey, config: K.config, notary: K.notary(key.pub), batchLog: log.publicKey, measurement: digest ? K.measurement(digest) : null, systemProgram: SystemProgram.programId }).instruction();
  const res = await act(`propose_notary grade ${grade}`, [create, ix], [admin, log]); W.slot = res.slot ?? W.slot;
  // an unregistered digest has no measurement account: the instruction cannot even name one (refused before the program, as the model)
  const m = W.proposeNotary(key.pub, grade, digest, opsPayer.publicKey.toBase58());
  agree(`A propose_notary grade ${grade}`, res, m);
  const n = { key, opsPayer, log: log.publicKey, grade, digest, batches: [], ok: res.ok && m.ok };
  if (n.ok) { n.index = (await program.account.notary.fetch(K.notary(key.pub), 'confirmed')).index; X.notaries.push(n); }
  return n;
}
async function activateNotary(X, n) {
  const { W } = X;
  const ix = await program.methods.activateNotary().accountsPartial({ config: K.config, notary: K.notary(n.key.pub), measurement: n.digest ? K.measurement(n.digest) : null }).instruction();
  const res = await act(`activate_notary grade ${n.grade}`, [ix], [X.cranker]); W.slot = res.slot ?? W.slot;
  const before = W.notary(n.key.pub)?.vouches?.length;
  const m = W.activateNotary(n.key.pub);
  agree(`A activate_notary grade ${n.grade} (notice, measurement, quorum)`, res, m, `vouches ${before}, weight ${W.notary(n.key.pub)?.weight}, genesis ${W.notary(n.key.pub)?.genesisVouch}`);
  if (res.ok && n.grade > 0) tally(X.stats, 'grade A activated');
  return res.ok;
}
async function vouch(X, n, w) {
  const { W } = X;
  const ix = await program.methods.vouchNotary().accountsPartial({ key: w.kp.publicKey, config: K.config, witness: K.witness(w.kp.publicKey), notary: K.notary(n.key.pub) }).instruction();
  const res = await act('vouch_notary', [ix], [w.kp]); W.slot = res.slot ?? W.slot;
  const mw = W.witnesses.get(hx(w.kp.publicKey.toBuffer()));
  agree('A vouch_notary (bond ≥ vouch_min_bond, age ≥ vouch_age or genesis, serving)', res, W.vouch(n.key.pub, w.kp.publicKey.toBuffer()),
    `bond ${mw?.bond}, age ${W.slot - (mw?.registered ?? 0)}, genesis ${mw?.genesis}, leaving ${mw?.leaveAt}`);
}
async function notaryLife(X) {
  const { W, R } = X;
  const k = R.int(10);
  const pick = st => R.pick(X.notaries.filter(n => W.notary(n.key.pub).status === st));
  if (k === 0 || !X.notaries.some(n => W.notary(n.key.pub).status === 'proposed')) {
    const g = R.pick([0, 1, 1, 2]);
    const digest = g === 0 ? null : (X.meas.length && R.bool(0.9) ? R.pick(X.meas).digest : null);
    if (g > 0 && !digest) return;   // a grade A proposal names a measurement account; with none it cannot be built
    return proposeNotary(X, g, digest);
  }
  if (k <= 3) { const n = pick('proposed'); if (n) await vouch(X, n, R.pick(X.wits.filter(w => !W.witnesses.get(hx(w.kp.publicKey.toBuffer())).closed))); return; }
  if (k <= 5) { const n = pick('proposed'); if (n) await activateNotary(X, n); return; }
  if (k === 6) {
    const n = R.pick(X.notaries.filter(n => ['proposed', 'active'].includes(W.notary(n.key.pub).status) && !X.busy.includes(n)));
    if (!n) return;
    const t0 = await held(K.pool(3)), acc = W.notary(n.key.pub).witnessAccrued;
    const res = await act('retire_notary', [await program.methods.retireNotary().accountsPartial({ admin: admin.publicKey, config: K.config, notary: K.notary(n.key.pub), witnessPool: K.pool(1), treasury: K.pool(3) }).instruction()], [admin]);
    W.slot = res.slot ?? W.slot; const m = W.retireNotary(n.key.pub); agree('A retire_notary', res, m);
    if (res.ok && m.ok) { const t1 = await held(K.pool(3)); check('A2-07 retire moves the unassigned witness accrual to the treasury', t1 - t0 === acc, () => `treasury +${t1 - t0}, accrual ${acc}`); if (acc > 0n) tally(X.stats, 'retire: accrual to the treasury'); }
    return;
  }
  if (k <= 8) {   // withdraw_bond: only retired, only after unbond_slots, never faulted; exact to the ops payer
    const n = R.pick(X.notaries); if (!n) return;
    const before = await lamports(n.opsPayer.publicKey);
    const res = await act('withdraw_bond', [await program.methods.withdrawBond().accountsPartial({ opsPayer: n.opsPayer.publicKey, config: K.config, notary: K.notary(n.key.pub) }).instruction()], [n.opsPayer]);
    W.slot = res.slot ?? W.slot; const mn = W.notary(n.key.pub), st = mn.status, m = W.withdrawBond(n.key.pub);
    agree(`A withdraw_bond (${st}, unbond_slots)`, res, m, `retired ${mn.retiredSlot} now ${W.slot}`);
    if (res.ok && m.ok) { check('L1 withdraw_bond pays the ops payer exactly the bond', (await lamports(n.opsPayer.publicKey)) - before + res.fee === m.amount, 'ops payer delta'); tally(X.stats, 'bond withdrawn'); }
    return;
  }
  // draw_ops (active or retired), exact
  const n = R.pick(X.notaries.filter(n => W.notary(n.key.pub).income > 0n)); if (!n) return;
  const mn = W.notary(n.key.pub), amt = R.big(1n, mn.income), before = await lamports(n.opsPayer.publicKey);
  const res = await act('draw_ops', [await program.methods.drawOps(new BN(amt.toString())).accountsPartial({ opsPayer: n.opsPayer.publicKey, config: K.config, notary: K.notary(n.key.pub) }).instruction()], [n.opsPayer]);
  W.slot = res.slot ?? W.slot; const st = mn.status; const m = W.drawOps(n.key.pub, amt);
  agree(`A draw_ops (${st})`, res, m);
  if (res.ok && m.ok) check('L1 draw_ops pays exactly the amount', (await lamports(n.opsPayer.publicKey)) - before + res.fee === amt, 'ops payer delta');
  await probe('draw_ops above the earnings', [await program.methods.drawOps(new BN((W.notary(n.key.pub).income + 1n).toString())).accountsPartial({ opsPayer: n.opsPayer.publicKey, config: K.config, notary: K.notary(n.key.pub) }).instruction()], [n.opsPayer]);
}

/** ownerKind: what the owner account is at registration (FZ-11: only a wallet, i.e. a system account, is accepted) */
async function registerWitness(X, { bond, owner = null, kp = null, ownerKind = 'wallet', ownerAccount = null } = {}) {
  const { W, R } = X;
  kp ||= Keypair.fromSeed(R.bytes(32)); owner ||= Keypair.fromSeed(R.bytes(32)).publicKey;   // the owner is a fresh account: it signs nothing (exact payouts)
  if ((await lamports(kp.publicKey)) < 1_000_000_000n) await airdrop(kp.publicKey, 2);
  const ix = await program.methods.registerWitness(owner, new BN(bond.toString())).accountsPartial({ key: kp.publicKey, ownerAccount: ownerAccount ?? owner, config: K.config, witness: K.witness(kp.publicKey), systemProgram: SystemProgram.programId }).instruction();
  const res = await act(`register_witness (owner ${ownerKind})`, [ix], [kp]); W.slot = res.slot ?? W.slot;
  const m = W.registerWitness(kp.publicKey.toBuffer(), bond, owner.toBase58(), ownerKind);
  agree(`A register_witness (bond ≥ witness_bond, owner ${ownerKind})`, res, m, `bond ${bond}`);
  if (res.ok) {
    const acc = await program.account.witness.fetch(K.witness(kp.publicKey), 'confirmed');
    check('W0 witness index = registration order', acc.index === W.witnesses.get(hx(kp.publicKey.toBuffer())).index, `${acc.index}`);
    const old = X.wits.find(w => w.kp.publicKey.equals(kp.publicKey));
    if (old) old.owner = owner; else X.wits.push({ kp, owner });
  }
  return res.ok;
}
async function setGenesis(X, w) {
  const res = await act('set_genesis_witness', [await program.methods.setGenesisWitness().accountsPartial({ admin: admin.publicKey, config: K.config, witness: K.witness(w.kp.publicKey) }).instruction()], [admin]);
  X.W.slot = res.slot ?? X.W.slot; agree('A set_genesis_witness', res, X.W.setGenesis(w.kp.publicKey.toBuffer()));
}
async function witnessLife(X) {
  const { W, R } = X;
  const live = X.wits.filter(w => !W.witnesses.get(hx(w.kp.publicKey.toBuffer())).closed);
  const k = R.int(10);
  if (k === 0 || live.length < 3) {
    const bond = R.pick([5_000_000n, 10_000_000n, 20_000_000n, 35_000_000n]);
    if (live.length >= 3 && R.bool(0.35)) {   // FZ-11: owners that are not wallets are refused at registration
      const kp = Keypair.fromSeed(R.bytes(32));
      const kinds = [['own witness PDA', () => K.witness(kp.publicKey)], ['witness pool', () => K.pool(1)], ['Clock sysvar', () => new PublicKey('SysvarC1ock11111111111111111111111111111111')],
        ['program id', () => PIDK], ['a tab (program-owned)', () => openTabs(X)[0]?.addr ?? K.pool(3)], ['a token account', () => X.owners[0].ata]];
      const [name, f] = R.pick(kinds); const owner = f();
      if (R.bool(0.2)) return registerWitness(X, { bond, kp, owner, ownerKind: 'mismatched account', ownerAccount: Keypair.generate().publicKey });
      return registerWitness(X, { bond, kp, owner, ownerKind: name });
    }
    return registerWitness(X, { bond });
  }
  if (k === 1) return R.bool(0.15) ? (async () => { const res = await act('end_genesis', [await program.methods.endGenesis().accountsPartial({ admin: admin.publicKey, config: K.config }).instruction()], [admin]); W.slot = res.slot ?? W.slot; agree('A end_genesis', res, W.endGenesis()); })() : setGenesis(X, R.pick(live));
  const w = R.pick(k <= 4 ? live : X.wits), mw = W.witnesses.get(hx(w.kp.publicKey.toBuffer()));
  if (k <= 3) {
    if (live.length <= 3) return;   // keep a quorum serving
    const res = await act('request_leave', [await program.methods.requestLeave().accountsPartial({ key: w.kp.publicKey, config: K.config, witness: K.witness(w.kp.publicKey) }).instruction()], [w.kp]);
    W.slot = res.slot ?? W.slot; agree('A request_leave', res, W.requestLeave(w.kp.publicKey.toBuffer()));
    return;
  }
  if (k <= 6) {   // close_witness by its key: only after leave_at; earnings + bond + rent exactly to the owner
    if (mw.closed) return;
    const before = await lamports(w.owner), r0 = await rent((await conn.getAccountInfo(K.witness(w.kp.publicKey))).data.length);
    const res = await act('close_witness (key)', [await program.methods.closeWitness().accountsPartial({ authority: w.kp.publicKey, config: K.config, witness: K.witness(w.kp.publicKey), owner: w.owner, witnessPool: K.pool(1) }).instruction()], [w.kp]);
    W.slot = res.slot ?? W.slot; const lv = mw.leaveAt; const m = W.closeWitness(w.kp.publicKey.toBuffer());
    agree('A close_witness by key (leave_at + witness_unbond)', res, m, `leave_at ${lv} now ${W.slot}`);
    if (res.ok && m.ok) { check('L1 witness close pays bond + earnings + rent to the owner', (await lamports(w.owner)) - before === m.amount + r0, () => `owner delta ≠ ${m.amount} + rent ${r0}`); tally(X.stats, 'witness left with its bond'); }
    return;
  }
  if (k <= 8) {
    if (mw.closed) return;
    const before = await lamports(w.owner);
    const res = await act('claim_witness', [await program.methods.claimWitness().accountsPartial({ key: w.kp.publicKey, config: K.config, witness: K.witness(w.kp.publicKey), owner: w.owner, witnessPool: K.pool(1) }).instruction()], [w.kp]);
    W.slot = res.slot ?? W.slot; const e = mw.earned; const m = W.claimWitness(w.kp.publicKey.toBuffer());
    // a claim below the rent-exempt minimum into an empty owner account fails at the runtime (rent), not in the program
    if (!res.ok && m.ok && /rent|InsufficientFundsForRent|insufficient funds for rent/i.test(String(res.err) + (res.logs || []).join(' '))) { W.witnesses.get(hx(w.kp.publicKey.toBuffer())).earned = e; W.witnessAllocated += e; W.pool.witness += e; W.ext.witnessClaims -= e; note('claim_witness of less than the rent-exempt minimum to an empty owner account fails at the runtime (the earnings stay; close_witness pays them with the bond)'); return; }
    agree('A claim_witness', res, m);
    if (res.ok && m.ok) check('L1 claim pays exactly the earnings', (await lamports(w.owner)) - before === m.amount, 'claim delta');
    return;
  }
  // probe: a leaving or closed witness cannot cosign or vouch; a close by a stranger is refused
  const stranger = X.cranker;
  if (!mw.closed) await probe('close_witness by a stranger', [await program.methods.closeWitness().accountsPartial({ authority: stranger.publicKey, config: K.config, witness: K.witness(w.kp.publicKey), owner: w.owner, witnessPool: K.pool(1) }).instruction()], [stranger]);
}

/* ------------------------------------------------------------------ the log (as round 1, on the final layout) */
function receiptsFor(n, seq, size, now, plant = []) {
  const rs = Array.from({ length: size }, (_, i) => ({ ...G.receipt(n.R, { notary: n.key.pub, seq, index: i, afterSlot: BigInt(Math.max(0, now - n.R.int(20))) }), flags: n.R.int(8) & 0b111 | (n.R.bool(0.2) ? 64 : 0) | ((n.R.bool(0.3) ? n.R.int(n.grade + 1) : 0) << 3) }));
  plant.forEach((p, i) => { if (i < size) rs[i] = { ...rs[i], ...p, notary: n.key.pub, batch_seq: seq, leaf_index: i }; });
  return rs;
}
async function postBatch(X, n, { plant = [], omit = null } = {}) {
  const { W, R } = X; n.R = R;
  const mn = W.notary(n.key.pub); const seq = mn.nextSeq, now = await slotNow();
  const size = Math.max(plant.length, R.range(1, 9));
  const receipts = receiptsFor(n, seq, size, now, plant), leaves = receipts.map(C.leaf);
  const tree = [...leaves]; if (omit !== null) tree[omit] = G.leafLike(R);
  const root = M.mth(tree);
  const fa = receipts.reduce((a, x) => (x.after_slot < a ? x.after_slot : a), receipts[0].after_slot), la = receipts.reduce((a, x) => (x.after_slot > a ? x.after_slot : a), 0n);
  const hm = C.headMsg(PID, DOMAIN, n.key.pub, seq, size, root, fa, la);
  const ix = await program.methods.postBatch(new BN(seq.toString()), [...root], size, new BN(fa.toString()), new BN(la.toString()))
    .accountsPartial({ payer: admin.publicKey, config: K.config, notary: K.notary(n.key.pub), batchLog: n.log, instructions: IXS }).instruction();
  const res = await act(`post_batch (${mn.status})`, [ed(n.key.pub, hm, C.sign(n.key, hm)), ix], [admin]);
  W.slot = res.slot ?? W.slot;
  const m = W.postBatch(n.key.pub, { seq, root, size, firstAfter: Number(fa), lastAfter: Number(la) });
  agree(`A post_batch (${mn.status})`, res, m);
  if (res.ok && m.ok && mn.batches.get(seq)?.budget === 0n) tally(X.stats, 'zero-budget batch posted');
  if (!res.ok && res.err === 'FreeBatchTooSoon') tally(X.stats, 'A2-18 zero-budget batch refused (too soon)');
  if (res.ok && m.ok) { const b = { seq, receipts, leaves, tree, root, size, cosigners: [] }; n.batches.push(b); return b; }
  if (!res.ok && res.err === 'FoldFirst') await fold(X, n);
  return null;
}
async function fold(X, n) {
  const { W } = X; const mn = W.notary(n.key.pub), e = BigInt(mn.epochs.size);
  const last = mn.batches.get(e * 4n + 3n); if (!last) return;
  await waitSlot(Number(last.slot) + MP.cosignWindow + 2);
  const res = await act('fold_epoch', [await program.methods.foldEpoch(new BN(e.toString())).accountsPartial({ payer: X.cranker.publicKey, config: K.config, notary: K.notary(n.key.pub), batchLog: n.log, epoch: K.epoch(n.key.pub, e), systemProgram: SystemProgram.programId }).instruction()], [X.cranker]);
  W.slot = res.slot ?? W.slot; agree('A fold_epoch', res, W.foldEpoch(n.key.pub, e));
}
async function seedFor(n, posted, seq) {
  const d = (await conn.getAccountInfo(n.log, 'confirmed')).data;
  const at = 72 + 16 * 96 + Number(seq % 8n) * 120;
  if (d.readBigUInt64LE(at) === seq && d.subarray(at + 88, at + 120).some(x => x)) return Buffer.from(d.subarray(at + 88, at + 120));
  const sh = (await conn.getAccountInfo(SLOT_HASHES, 'confirmed')).data, cnt = Number(sh.readBigUInt64LE(0));
  let best = null;
  for (let i = 0; i < cnt; i++) { const slot = sh.readBigUInt64LE(8 + i * 40); if (slot >= posted + 2n && (best === null || slot < best.slot)) best = { slot, hash: Buffer.from(sh.subarray(16 + i * 40, 48 + i * 40)) }; }
  return best ? best.hash : null;
}
async function cosign(X, n, b, w) {
  const { W } = X; const mb = W.notary(n.key.pub).batches.get(b.seq); if (!mb) return;
  await waitSlot(mb.slot + MP.cosignDelay + 1);
  const seed = await seedFor(n, BigInt(mb.slot), b.seq); if (!seed) return;
  const idx = C.sampleIndex(seed, b.root, w.kp.publicKey.toBuffer(), b.size);
  const ix = await program.methods.cosign(new BN(b.seq.toString()), C.encodeReceipt(b.receipts[idx]), M.inclusionPath(idx, b.tree).map(x => [...x]))
    .accountsPartial({ key: w.kp.publicKey, config: K.config, witness: K.witness(w.kp.publicKey), notary: K.notary(n.key.pub), batchLog: n.log, witnessPool: K.pool(1), slotHashes: SLOT_HASHES }).instruction();
  const res = await act('cosign', [ix], [w.kp]); W.slot = res.slot ?? W.slot;
  const mw = W.witnesses.get(hx(w.kp.publicKey.toBuffer()));
  const m = W.cosign(n.key.pub, w.kp.publicKey.toBuffer(), b.seq, b.tree[idx], M.inclusionPath(idx, b.tree), seed);
  agree('A cosign (serving witness only)', res, m, `leaving ${mw?.leaveAt} closed ${mw?.closed}`);
  if (res.ok && m.ok) b.cosigners.push(hx(w.kp.publicKey.toBuffer()));
}
async function verifySim(n, rc, proof) {
  const ix = await program.methods.verify(C.encodeReceipt(rc), proof.map(x => [...x]), null).accountsPartial({ config: K.config, notary: K.notary(n.key.pub), batchLog: n.log, epoch: null }).instruction();
  const res = await tx([ix], [admin], { simulate: true });
  return res;
}
const b0seq = x => x;
async function verifyOne(X, n, b, k) {
  const { W } = X; const rc = b.receipts[k], proof = M.inclusionPath(k, b.tree);
  const res = await verifySim(n, rc, proof);
  const mn = W.notary(n.key.pub);
  const m = W.ringHas(mn, b.seq) ? W.verify(rc, proof) : { ok: false, err: 'NeedEpoch' };
  tally(out.verifies ||= {}, `${mn.status}: ${res.ok ? 'ok' : res.err}`);
  agree(`V verify (${mn.status})`, res, m, `seq ${b.seq} idx ${k}`);
  if (res.ok && m.ok && HAS.iface) {
    const raw = Buffer.from(res.returnData.data[0], 'base64');
    check('V return data from the program', res.returnData.programId === PIDK.toBase58(), 'program id');
    check('I1 VerifyResult v2: 401 bytes, version 2 (CONTRACT §3 stable interface)', raw.length === 401 && raw[0] === 2, `${raw.length} B, version ${raw[0]}`);
    const d = C.readFixed(C.VERIFY_RESULT_V2, raw), md = m.data;
    const want = { ...md, provider_id: rc.provider_id, endpoint_id: rc.endpoint_id, signers: md.signers_fixed, batch_seq: md.batch_seq, after_slot: md.after_slot, before_slot: md.before_slot };
    for (const [name] of C.VERIFY_RESULT_V2.fields) {
      const a = d[name], b = want[name];
      check(`V4 VerifyResult v2 ${name} = model`, JSON.stringify(typeof a === 'number' || typeof a === 'boolean' || Array.isArray(a) ? a : String(a)) === JSON.stringify(typeof b === 'number' || typeof b === 'boolean' || Array.isArray(b) ? b : String(b)),
        () => `${name}: chain ${JSON.stringify(a)}, model ${JSON.stringify(b)} (${mn.status}, seq ${b0seq(b)})`);
    }
  } else if (res.ok && m.ok) {
    const d = RAW.types.decode('VerifyResult', Buffer.from(res.returnData.data[0], 'base64'));
    check('V return data from the program', res.returnData.programId === PIDK.toBase58(), 'program id');
    for (const [k2, v] of Object.entries({ grade: d.grade, notary_faulted: d.notary_faulted, witnesses: d.witnesses, signers_bond: String(d.signers_bond), leaf: hx(d.leaf), before_slot: String(d.before_slot), ...(HAS.budget ? { witness_budget: String(d.witness_budget) } : {}) }))
      check(`V4 return data ${k2} = model`, String(v) === String(m.data[k2]), () => `${k2}: chain ${v}, model ${m.data[k2]} (${mn.status})`);
  }
}

/* ------------------------------------------------------------------ tabs, settles, the holder exemption */
async function openTab(X, owner, force = {}) {
  const { W, R } = X; const id = X.tabs.length + 1000 * (X.worldNo || 0);
  const dep = force.dep ?? BigInt(R.pick([500_000, 5_000_000, 40_000_000, 200_000_000, 3_000_000_000])), cap = force.cap ?? BigInt(R.pick([500_000, 3_000_000, 20_000_000, 100_000_000]));
  const minGrade = force.minGrade ?? R.pick([0, 0, 0, 1, 2]);
  const ix = await program.methods.openTab(new BN(id), new BN(dep.toString()), [...sha256(R.bytes(32))], new BN(cap.toString()), minGrade).accountsPartial({ owner: owner.kp.publicKey, config: K.config, tab: K.tab(owner.kp.publicKey, id), systemProgram: SystemProgram.programId }).instruction();
  const res = await act('open_tab', [ix], [owner.kp]); W.slot = res.slot ?? W.slot;
  const m = W.openTab(owner.key, dep, cap, minGrade);
  agree('A open_tab (deposit and cap limits)', res, m, `deposit ${dep} cap ${cap}`);
  if (res.ok && m.ok) X.tabs.push({ owner, id, modelId: m.id, addr: K.tab(owner.kp.publicKey, id) });
  else if (m.ok && !res.ok) W.tabs.delete(m.id);
}
const openTabs = X => X.tabs.filter(t => !X.W.tabs.get(t.modelId).closed);
async function settle(X, t, n) {
  const { W, R } = X;
  const mt = W.tabs.get(t.modelId), k = hx(n.key.pub);
  const done = mt.meters.get(k) ?? 0n, ex0 = mt.exempts?.get(k) ?? 0n, tk = mt.tokens?.get(k) ?? { tin: 0n, tout: 0n };
  const paid = done + R.pick([0n, 0n, 1n, 3n, 10n, 40n]), ex = ex0 + R.pick([0n, 0n, 1n, 2n, 4n, 7n]);
  const ti = tk.tin + BigInt(R.pick([0, R.int(500)])), to = tk.tout + BigInt(R.pick([0, R.int(500)]));
  const a = await program.account.tab.fetch(t.addr, 'confirmed');
  const gen = big(a.openedSlot), mr = R.bytes(32);
  // the Holder passed: the owner's (usually), another owner's (hostile), or none
  const holderOwner = ex > ex0 ? (R.bool(0.85) ? t.owner : R.pick(X.owners)) : (R.bool(0.1) ? t.owner : null);
  const hAddr = holderOwner ? K.holder(holderOwner.kp.publicKey) : null;
  const hExists = hAddr ? !!(await conn.getAccountInfo(hAddr, 'confirmed')) : false;
  if (HAS.reserve && R.bool(0.7)) await reserve(X, t, n);
  const msg = C.settleMsg(PID, DOMAIN, t.addr.toBuffer(), gen, paid, ex, ti, to, mr);
  let b = program.methods.settle(new BN(paid.toString()), new BN(ex.toString()), new BN(ti.toString()), new BN(to.toString()), [...mr])
    .accountsPartial({ config: K.config, notary: K.notary(n.key.pub), tab: t.addr, witnessPool: K.pool(1), fidelity: K.pool(2), treasury: K.pool(3), instructions: IXS });
  if (hAddr && hExists) b = b.remainingAccounts([{ pubkey: hAddr, isSigner: false, isWritable: true }]);
  const st = W.notary(n.key.pub).status, was = W.notary(n.key.pub).wasActive;
  const res = await act(`settle (${st}${ex > ex0 ? ', exempt' : ''})`, [ed(n.key.pub, msg, C.sign(n.key, msg)), await b.instruction()], [admin]);
  W.slot = res.slot ?? W.slot;
  const h0 = holderOwner ? W.holders.get(holderOwner.key) : null, used0 = h0 ? (h0.day === Math.floor(W.slot / MP.daySlots) ? h0.used : 0n) : null;
  const tr0 = W.pool.treasury, wp0 = W.pool.witness;
  const m = W.settleX(n.key.pub, t.modelId, { paid, exempt: ex, tin: ti, tout: to }, gen, hExists ? holderOwner.key : null);
  if (!res.ok && st === 'retired' && !was) tally(X.stats, 'settle by a never-activated retired notary refused (FZ-12)');
  if (!res.ok && st === 'retired' && was && W.slot > W.notary(n.key.pub).retiredSlot + MP.retireSettleSlots) tally(X.stats, 'retired settle past the window refused (A2-07)');
  agree(`A settle (${st}${ex > ex0 ? ', exempt' : ''})`, res, m, `holder ${holderOwner ? (holderOwner === t.owner ? 'own' : 'other') : 'none'} exists ${hExists} used ${used0} +${ex - ex0} was_active ${was} retired ${W.notary(n.key.pub).retiredSlot} now ${W.slot}`);
  if (res.ok && m.ok) {
    const ev = settledEvent(res.logs);
    if (ev) {
      check('A2-02 Settled event: exempt admitted / dropped = model', String(ev.exempt) === String(m.exempt) && String(ev.exemptDropped ?? ev.exempt_dropped) === String(m.dropped), () => `chain ${ev.exempt}/${ev.exemptDropped ?? ev.exempt_dropped}, model ${m.exempt}/${m.dropped}`);
      check('S1 Settled event: calls and amount = model', String(ev.calls) === String(m.calls) && String(ev.amount) === String(m.delta), () => `chain ${ev.calls}/${ev.amount}, model ${m.calls}/${m.delta}`);
    }
    if (m.dropped > 0n) tally(X.stats, m.calls > 0n ? 'exempt dropped while paid calls settled (A2-02)' : 'exempt dropped');
    if (st === 'retired') { tally(X.stats, 'retired settle within the window'); check('A2-07 a retired notary\'s witness share goes to the treasury', W.pool.witness === wp0 && W.pool.treasury - tr0 === m.split.treasury, 'model split'); }
    if (m.exempt > 0n) tally(X.stats, 'exempt calls settled');
    if (m.toBond > 0n) tally(X.stats, 'bond accrued from settle');
    const h = W.holders.get(t.owner.key);
    if (m.exempt > 0n) check('X1 exempt calls per owner per day ≤ exempt_quota', h.used <= BigInt(MP.exemptQuota), `${h.used}`);
  }
}
const evParser = new anchor.EventParser(PIDK, RAW);
function settledEvent(logs) { try { for (const e of evParser.parseLogs(logs || [])) if (e.name === 'Settled' || e.name === 'settled') return e.data; } catch {} return null; }
/** A2-04/A2-16 (when the build has it): the notary's signed cumulative reservation of the tab's deposit */
async function reserve(X, t, n, want = null) {
  const { W, R } = X; const mt = W.tabs.get(t.modelId), k = hx(n.key.pub);
  const cur = mt.res?.get(k)?.reserved ?? 0n;
  want ??= R.pick([cur + 1_000_000n, cur + 5_000_000n, cur + mt.balance, cur + R.big(1n, 30_000_000n), cur]);
  const gen = big((await program.account.tab.fetch(t.addr, 'confirmed')).openedSlot);
  const msg = C.reserveMsg(PID, DOMAIN, t.addr.toBuffer(), gen, want);
  const ix = await program.methods.reserve(new BN(want.toString())).accountsPartial({ config: K.config, notary: K.notary(n.key.pub), tab: t.addr, instructions: IXS }).instruction();
  const res = await act(`reserve (${W.notary(n.key.pub).status})`, [ed(n.key.pub, msg, C.sign(n.key, msg)), ix], [admin]);
  W.slot = res.slot ?? W.slot;
  const m = W.reserve(n.key.pub, t.modelId, want, gen);
  agree(`A reserve (${W.notary(n.key.pub).status})`, res, m, `want ${want} cur ${cur} balance ${mt.balance}`);
  if (R.bool(0.1)) { const other = C.keypair(R.bytes(32)); await probe('reserve signed by another key', [ed(other.pub, msg, C.sign(other, msg)), ix], [admin]); }
}
/** A2-05: permissionless free_meter of a faulted notary's slot, or of a retired one past retire_settle_slots */
async function freeMeter(X, t, n) {
  const { W } = X; const mn = W.notary(n.key.pub);
  const ix = await program.methods.freeMeter().accountsPartial({ config: K.config, notary: K.notary(n.key.pub), tab: t.addr }).instruction();
  const res = await act(`free_meter (${mn.status})`, [ix], [X.cranker]); W.slot = res.slot ?? W.slot;
  const m = W.freeMeter(n.key.pub, t.modelId);
  agree(`A free_meter (${mn.status})`, res, m, `retired ${mn.retiredSlot} now ${W.slot}`);
  if (res.ok && m.ok) { tally(X.stats, `meter freed (${mn.status})`); const a = await program.account.tab.fetch(t.addr, 'confirmed'); check('A2-05 the freed slot is empty', !a.meters.some(x => x.notary === n.index + 1), 'meter still there'); }
}
async function tabLife(X) {
  const { W, R } = X;
  const k = R.int(7);
  if (k === 0 || !openTabs(X).length) return openTab(X, R.pick(X.owners));
  const t = R.pick(openTabs(X)), mt = W.tabs.get(t.modelId);
  if (k === 6) {   // free_meter: mostly a notary that holds a slot on this tab, in any state
    const holders = X.notaries.filter(n => mt.meters.has(hx(n.key.pub)));
    const n = R.bool(0.8) && holders.length ? R.pick(holders) : R.pick(X.notaries); if (!n) return;
    return freeMeter(X, t, n);
  }
  if (k === 1) {
    const amt = BigInt(R.pick([1_000_000, 50_000_000, 2_500_000_000]));
    const res = await act('top_up', [await program.methods.topUp(new BN(amt.toString())).accountsPartial({ owner: t.owner.kp.publicKey, config: K.config, tab: t.addr, systemProgram: SystemProgram.programId }).instruction()], [t.owner.kp]);
    W.slot = res.slot ?? W.slot; agree('A top_up (max_tab_deposit, closing)', res, W.topUp(t.modelId, amt));
    return;
  }
  if (k === 2) {
    if (mt.closeAt === null) { const res = await act('request_close', [await program.methods.requestClose().accountsPartial({ owner: t.owner.kp.publicKey, config: K.config, tab: t.addr }).instruction()], [t.owner.kp]); W.slot = res.slot ?? W.slot; agree('A request_close', res, W.requestClose(t.modelId, t.owner.key)); }
    else {
      const before = await lamports(t.owner.kp.publicKey), r0 = await rent((await conn.getAccountInfo(t.addr)).data.length);
      const res = await act('close_tab', [await program.methods.closeTab().accountsPartial({ config: K.config, tab: t.addr, owner: t.owner.kp.publicKey }).instruction()], [X.cranker]);
      W.slot = res.slot ?? W.slot; const m = W.closeTab(t.modelId);
      agree('A close_tab', res, m);
      if (res.ok && m.ok) check('L1 close_tab returns balance + rent to the owner', (await lamports(t.owner.kp.publicKey)) - before === m.amount + r0, 'owner delta');
    }
    return;
  }
  const live = X.notaries.filter(n => W.notary(n.key.pub).status !== 'faulted' || R.bool(0.2));
  const retired = X.notaries.filter(n => W.notary(n.key.pub).status === 'retired');
  await settle(X, t, R.bool(0.5) ? R.pick(X.busy) : R.bool(0.3) && retired.length ? R.pick(retired) : R.pick(live.length ? live : X.notaries));
}
async function holderLife(X) {
  const { W, R } = X;
  const k = R.int(8);
  if (k <= 4) {   // refresh_exempt: signed and paid by the tab owner (A2-02/03); a third party is refused; the owner's token account (or someone else's, or a look-alike mint)
    const t = R.pick(openTabs(X)); if (!t) return;
    const src = R.bool(0.75) ? t.owner : R.pick(X.owners), fake = R.bool(0.12);
    const acct = fake ? src.fata : src.ata;
    const bal = fake ? 5000n : (await conn.getTokenAccountBalance(src.ata, 'confirmed').then(x => BigInt(x.value.amount)).catch(() => 0n)) / WHOLE;
    const prevTab = W.holders.get(t.owner.key)?.tab;
    const signer = R.bool(0.85) ? t.owner.kp : R.pick([X.cranker, R.pick(X.owners).kp]);
    const ix = await program.methods.refreshExempt().accountsPartial({ payer: signer.publicKey, config: K.config, tab: t.addr, holder: K.holder(t.owner.kp.publicKey), tokenAccount: acct, systemProgram: SystemProgram.programId }).instruction();
    const res = await act(`refresh_exempt (${signer === t.owner.kp ? 'owner' : 'third party'})`, [ix], [signer]); W.slot = res.slot ?? W.slot;
    const m = W.refreshExempt(t.modelId, { accountOwner: src.key, mintOk: !fake, whole: bal, signer: signer === t.owner.kp ? t.owner.key : signer.publicKey.toBase58() });
    agree('A refresh_exempt (signed by the tab owner, root mint, ≥ holder_min whole tokens)', res, m, `signer owner ${signer === t.owner.kp} account owner ${src === t.owner} fake ${fake} whole ${bal}`);
    if (res.ok && m.ok) {
      if (m.fresh) (X.holderPayers ||= new Map()).set(t.owner.key, signer.publicKey);
      if (prevTab !== undefined && prevTab !== t.modelId) tally(X.stats, 'exemption re-pointed by its owner');
      // AP-13 (disclosed): owners exempt now that hold no bag of their own
      const exemptNow = X.owners.filter(o => { const h = W.holders.get(o.key); return h && h.until + MP.daySlots >= W.slot; });
      const bags = (await Promise.all(exemptNow.map(o => conn.getTokenAccountBalance(o.ata, 'confirmed').then(x => BigInt(x.value.amount) / WHOLE >= MP.holderMin).catch(() => false)))).filter(Boolean).length;
      if (exemptNow.length > bags) tally(X.stats, 'AP-13: more owners exempt than bags held');
    }
    return;
  }
  if (k <= 6) {   // AP-13: move a bag between wallets (exact amounts)
    const from = R.pick(X.owners), to = R.pick(X.owners.filter(o => o !== from));
    const bal = await conn.getTokenAccountBalance(from.ata, 'confirmed').then(x => BigInt(x.value.amount)).catch(() => 0n);
    if (!bal) return;
    await spl.transfer(conn, from.kp, from.ata, to.ata, from.kp, bal, [], { commitment: 'confirmed' });
    tally(X.stats, 'bag moved between wallets');
    return;
  }
  // the owner drops its record (rent to whoever paid it), or a stranger tries
  const o = R.pick(X.owners.filter(o => W.holders.has(o.key))); if (!o) return;
  const payer = X.holderPayers?.get(o.key) ?? X.cranker.publicKey, before = await lamports(payer), r0 = await rent((await conn.getAccountInfo(K.holder(o.kp.publicKey))).data.length);
  if (R.bool(0.3)) { await probe('close_holder by a stranger', [await program.methods.closeHolder().accountsPartial({ authority: X.cranker.publicKey, config: K.config, holder: K.holder(o.kp.publicKey), payer }).instruction()], [X.cranker]); return; }
  const res = await act('close_holder (owner)', [await program.methods.closeHolder().accountsPartial({ authority: o.kp.publicKey, config: K.config, holder: K.holder(o.kp.publicKey), payer }).instruction()], [o.kp]);
  W.slot = res.slot ?? W.slot; const m = W.closeHolder(o.key);
  agree('A close_holder by its owner', res, m);
  if (res.ok && m.ok) { check('L1 close_holder returns the rent to its payer', (await lamports(payer)) - before + (payer.equals(o.kp.publicKey) ? res.fee : 0n) === r0, 'payer delta'); X.holderPayers?.delete(o.key); }
}

/* ------------------------------------------------------------------ faults on every notary state (Fidelity Fund never shrinks) */
async function faultLife(X) {
  const { W, R } = X;
  const n = R.pick(X.notaries.filter(n => !X.busy.includes(n))); if (!n) return; const mn = W.notary(n.key.pub); if (!mn) return;
  const recipient = Keypair.fromSeed(R.bytes(32)).publicKey;
  await airdrop(recipient, 0.01);   // a funded recipient: a bounty below the rent-exempt minimum to an empty account would fail at the runtime
  const recBase = await lamports(recipient);
  const acc = { prover: admin.publicKey, recipient, config: K.config, notary: K.notary(n.key.pub), batchLog: n.log, fidelity: K.pool(2), instructions: IXS, epoch: null };
  const seq = mn.faultSeq !== null && R.bool(0.6) ? (mn.faultSeq > 0n ? mn.faultSeq - 1n : 0n) : mn.nextSeq + BigInt(R.int(3));
  const h1 = C.headMsg(PID, DOMAIN, n.key.pub, seq, 3, G.leafLike(R), 0n, 0n), h2 = C.headMsg(PID, DOMAIN, n.key.pub, seq, 3, G.leafLike(R), 0n, 0n);
  const RA = C.HEAD_ROOT_AT, H = m => ({ size: 3, root: [...m.subarray(RA, RA + 32)], firstAfterSlot: new BN(0), lastAfterSlot: new BN(0) });
  if (R.bool(0.3)) {   // A2-09: two conflicting heads signed for another cluster are no fault here
    const d = R.bytes(32), x1 = C.headMsg(PID, d, n.key.pub, seq, 3, G.leafLike(R), 0n, 0n), x2 = C.headMsg(PID, d, n.key.pub, seq, 3, G.leafLike(R), 0n, 0n);
    await probe(`F1 equivocation with heads signed for another cluster (${mn.status})`, [ed(n.key.pub, x1, C.sign(n.key, x1)), ed(n.key.pub, x2, C.sign(n.key, x2)), await program.methods.proveEquivocation(new BN(seq.toString()), H(x1), H(x2), null).accountsPartial(acc).instruction()], [admin]);
  }
  // hostile first: one head twice is no fault (F1), whatever the state
  await probe(`F1 equivocation with one head twice (${mn.status})`, [ed(n.key.pub, h1, C.sign(n.key, h1)), ed(n.key.pub, h1, C.sign(n.key, h1)), await program.methods.proveEquivocation(new BN(seq.toString()), H(h1), H(h1), null).accountsPartial(acc).instruction()], [admin]);
  if (X.faults >= 4) return;
  const st = mn.status, fundBefore = await held(K.pool(2)), mFund = W.pool.fidelity;
  const ixs = [ed(n.key.pub, h1, C.sign(n.key, h1)), ed(n.key.pub, h2, C.sign(n.key, h2)), await program.methods.proveEquivocation(new BN(seq.toString()), H(h1), H(h2), null).accountsPartial(acc).instruction()];
  const res = await act(`prove_equivocation (${st})`, ixs, [admin]); W.slot = res.slot ?? W.slot;
  const m = W.proveEquivocation(n.key.pub, { programId: PID, notary: n.key.pub, seq, size: 3, root: h1.subarray(RA, RA + 32) }, C.sign(n.key, h1), { programId: PID, notary: n.key.pub, seq, size: 3, root: h2.subarray(RA, RA + 32) }, C.sign(n.key, h2));
  agree(`A prove_equivocation (${st})`, res, m, `seq ${seq} fault_seq ${mn.faultSeq}`);
  if (res.ok && m.ok) {
    X.faults = (X.faults || 0) + 1; tally(X.stats, `fault on a ${st} notary`);
    const got = (await lamports(recipient)) - recBase;
    check('F5 bounty = min(cap, fund_before·bps, forfeited)', got === m.bounty, () => `chain ${got}, model ${m.bounty} (forfeited ${m.forfeited}, fund ${mFund})`);
    check('F6 the Fidelity Fund never shrinks on a fault', (await held(K.pool(2))) >= fundBefore, () => `${fundBefore} → ${W.pool.fidelity}`);
    await probe('F2 the same proof again', ixs, [admin]);
  }
}

/* ------------------------------------------------------------------ the example consumer: a bounty paid only for a sealed answer */
const RESP = (salt, bytes) => sha256(Buffer.from('APOSTILLE-RESP-1'), salt, bytes);
async function bountyLife(X) {
  const { W, R } = X; if (!consumer || !out.programs.consumer) return;
  const n = R.pick(X.notaries.filter(n => W.notary(n.key.pub).status === 'active')); if (!n) return;
  const creator = R.pick(X.owners), claimer = R.pick(X.owners);
  const ctab = R.pick(openTabs(X).filter(t => t.owner === claimer)) || R.pick(openTabs(X)); if (!ctab) return;
  const model = R.pick(G.MODELS), rc = R.bytes(32), verdict = Buffer.from(R.pick(['VERDICT: YES', 'PASS', 'ok 42']));
  const minGrade = R.pick([0, 0, W.notary(n.key.pub).grade, W.notary(n.key.pub).grade + 1]), minW = R.pick([0, 0, 0, 1]);
  const id = X.bounties++, bounty = pdaOf(consumer.programId, 'bounty', creator.kp.publicKey, u64(id)), L = BigInt(R.pick([1_000_000, 7_000_000]));
  let res = await act('consumer open_bounty', [await consumer.methods.openBounty(new BN(id), [...sha256(Buffer.from(model))], minGrade, minW, [...rc], verdict, new BN(L.toString())).accountsPartial({ creator: creator.kp.publicKey, bounty, systemProgram: SystemProgram.programId }).instruction()], [creator.kp]);
  if (!res.ok) return;
  const salt = R.bytes(32);
  const good = Buffer.from(JSON.stringify({ v: 1, status: 200, body: { text: `${verdict.toString()} because ${R.int(1000)}` } }));
  const bare = Buffer.from(JSON.stringify({ v: 1, status: 200, body: { text: `no ${R.int(1000)}` } }));
  const now = await slotNow();
  const base = { model_reported: model, request_commit: rc, tab: ctab.addr.toBuffer(), after_slot: BigInt(now - 2), flags: 2 };
  const variants = [
    { name: 'good', r: { ...base, response_commit: RESP(salt, good) } },
    { name: 'another model', r: { ...base, model_reported: model + 'x', response_commit: RESP(salt, good) } },
    { name: 'another request', r: { ...base, request_commit: R.bytes(32), response_commit: RESP(salt, good) } },
    { name: 'answer without the verdict', r: { ...base, response_commit: RESP(salt, bare) } },
    { name: 'grade above the notary', r: { ...base, flags: 2 | (Math.min(2, W.notary(n.key.pub).grade + 1) << 3), response_commit: RESP(salt, good) } },
  ];
  const b = await postBatch(X, n, { plant: variants.map(v => v.r) }); if (!b) return;
  if (minW > 0 && R.bool(0.7)) for (const w of X.wits.slice(0, 2)) await cosign(X, n, b, w);
  const pickI = R.int(variants.length), staged = R.pick([good, good, bare]);
  const stage = pdaOf(consumer.programId, 'stage', claimer.kp.publicKey, bounty);
  res = await act('consumer stage_open', [await consumer.methods.stageOpen(staged.length).accountsPartial({ claimer: claimer.kp.publicKey, bounty, stage, systemProgram: SystemProgram.programId }).instruction(),
    await consumer.methods.stageWrite(0, staged).accountsPartial({ claimer: claimer.kp.publicKey, stage }).instruction()], [claimer.kp]);
  if (!res.ok) return;
  const rc0 = b.receipts[pickI], proof = M.inclusionPath(pickI, b.tree);
  const before = await lamports(claimer.kp.publicKey), stageRent = BigInt((await conn.getAccountInfo(stage)).lamports), bountyRent = BigInt((await conn.getAccountInfo(bounty)).lamports) - L;
  res = await act('consumer claim', [await consumer.methods.claim(C.encodeReceipt(rc0), proof.map(x => [...x]), null, [...salt]).accountsPartial({ claimer: claimer.kp.publicKey, tab: ctab.addr, bounty, stage, creator: creator.kp.publicKey, apostille: PIDK, config: K.config, notary: K.notary(n.key.pub), batchLog: n.log, epoch: null }).instruction()], [claimer.kp]);
  W.slot = res.slot ?? W.slot;
  // the model of the bounty (consumer doc + CONTRACT §2 return data): verify, policy, the claimer's own tab, commit, verdict
  const v = W.verify(rc0, proof);
  const mt = W.tabs.get(ctab.modelId);
  const why = !v.ok ? 'verify ' + v.err : v.data.model_reported_hash !== hx(sha256(Buffer.from(model))) ? 'model' : v.data.grade < minGrade ? 'grade' : v.data.witnesses < minW ? 'witnesses'
    : v.data.notary_faulted ? 'faulted' : v.data.request_commit !== hx(rc) ? 'request' : (mt.owner !== claimer.key) ? 'not the claimer\'s tab'
    : hx(RESP(salt, staged)) !== v.data.response_commit ? 'response' : !staged.includes(verdict) ? 'verdict' : null;
  agree('A consumer claim pays ⇔ sealed answer meets the policy (no payout without proof)', res, why ? { ok: false, err: why } : { ok: true }, `variant ${variants[pickI].name}`);
  if (res.ok) { check('L1 consumer claim pays the escrow + the stage rent to the claimer', (await lamports(claimer.kp.publicKey)) - before + res.fee === L + stageRent + (claimer === creator ? bountyRent : 0n), 'claimer delta'); tally(X.stats, 'bounty paid'); }
  else check('L1 a refused claim leaves the escrow', (await conn.getAccountInfo(bounty))?.lamports >= Number(L), 'escrow moved');
}

/* ------------------------------------------------------------------ devx examples: treasury and resolver (their README rules) */
function contains(hay, needle, phrase) {
  for (let i = 0; i + needle.length <= hay.length; i++) if (hay.subarray(i, i + needle.length).equals(needle)) {
    if (!phrase) return true;
    const al = c => c !== undefined && /[A-Za-z0-9]/.test(String.fromCharCode(c));
    if (!al(hay[i - 1]) && !al(hay[i + needle.length])) return true;
  }
  return false;
}
async function treasuryLife(X) {
  const { W, R } = X; if (!treasuryP) return;
  const n = R.pick(X.notaries.filter(n => W.notary(n.key.pub).status === 'active')); if (!n) return;
  const op = R.pick(X.owners), id = BigInt(X.treas.length + 1), model = R.pick(G.MODELS);
  const treasury = pdaOf(treasuryP.programId, 'treasury', op.kp.publicKey, u64(id)), cap = BigInt(R.pick([50_000_000, 300_000_000]));
  let res = await act('treasury init+deposit', [await treasuryP.methods.initTreasury(new BN(id.toString()), [...sha256(Buffer.from(model))], 0, 0, new BN(cap.toString())).accountsPartial({ operator: op.kp.publicKey, treasury, systemProgram: SystemProgram.programId }).instruction(),
    await treasuryP.methods.deposit(new BN(400_000_000)).accountsPartial({ from: op.kp.publicKey, treasury, systemProgram: SystemProgram.programId }).instruction()], [op.kp]);
  if (!res.ok) return; X.treas.push(treasury);
  const spend = BigInt(R.int(1000)), amount = BigInt(R.pick([10_000_000, 49_999_999, 60_000_000, 250_000_000])), recipient = Keypair.fromSeed(R.bytes(32)).publicKey, rc = R.bytes(32);
  const proposal = pdaOf(treasuryP.programId, 'proposal', treasury, u64(spend));
  res = await act('treasury propose', [await treasuryP.methods.propose(new BN(spend.toString()), recipient, new BN(amount.toString()), [...rc]).accountsPartial({ operator: op.kp.publicKey, treasury, proposal, systemProgram: SystemProgram.programId }).instruction()], [op.kp]);
  check('A treasury propose ⇔ amount ≤ max_spend', res.ok === (amount <= cap), () => `chain ${res.ok ? 'ok' : res.err}, amount ${amount} cap ${cap}`);
  if (!res.ok) return;
  const filed = res.slot; await waitSlot(filed + 2);
  const salt = R.bytes(32), line = `APPROVE ${spend} ${recipient.toBase58()} ${amount}`;
  const good = Buffer.from(JSON.stringify({ v: 1, status: 200, body: { text: `${line}.` } })), more = Buffer.from(JSON.stringify({ v: 1, status: 200, body: { text: `${line}0` } }));
  const now = await slotNow();
  const base = { model_reported: model, request_commit: rc, after_slot: BigInt(now - 1), flags: 2 };
  const variants = [{ ...base, response_commit: RESP(salt, good) }, { ...base, response_commit: RESP(salt, more) }, { ...base, after_slot: BigInt(filed), response_commit: RESP(salt, good) },
    { ...base, model_reported: 'other', response_commit: RESP(salt, good) }, { ...base, request_commit: R.bytes(32), response_commit: RESP(salt, good) }];
  const b = await postBatch(X, n, { plant: variants }); if (!b) return;
  const staged = R.pick([good, good, more]);
  await act('treasury stage', [await treasuryP.methods.stage(0, staged).accountsPartial({ operator: op.kp.publicKey, treasury, proposal }).instruction()], [op.kp]);
  for (let tries = 0; tries < 2; tries++) {
    const i = R.int(variants.length), rcpt = b.receipts[i], proof = M.inclusionPath(i, b.tree);
    const before = await lamports(recipient), executed = (await treasuryP.account.proposal.fetch(proposal, 'confirmed')).executed;
    res = await act('treasury execute', [await treasuryP.methods.execute([...salt], C.encodeReceipt(rcpt), proof.map(x => [...x]), null).accountsPartial({ treasury, proposal, recipient, apostille: PIDK, config: K.config, notary: K.notary(n.key.pub), batchLog: n.log, epoch: null }).instruction()], [X.cranker]);
    W.slot = res.slot ?? W.slot;
    const v = W.verify(rcpt, proof);
    const why = executed ? 'done' : !v.ok ? 'verify ' + v.err : v.data.model_reported_hash !== hx(sha256(Buffer.from(model))) || v.data.notary_faulted ? 'policy' : BigInt(v.data.after_slot) <= BigInt(filed) ? 'stale'
      : v.data.request_commit !== hx(rc) ? 'request' : hx(RESP(salt, staged)) !== v.data.response_commit ? 'commit' : !contains(staged, Buffer.from(line), true) ? 'not approved' : null;
    agree('A treasury execute pays ⇔ sealed approval of exactly this spend', res, why ? { ok: false, err: why } : { ok: true }, `variant ${i}`);
    if (res.ok) { check('L1 treasury pays the recipient exactly the amount', (await lamports(recipient)) - before === amount, 'recipient delta'); tally(X.stats, 'treasury spend executed'); }
  }
}
async function resolverLife(X) {
  const { W, R } = X; if (!resolverP) return;
  const n = R.pick(X.notaries.filter(n => W.notary(n.key.pub).status === 'active')); if (!n) return;
  const creator = R.pick(X.owners), sub = R.pick(X.owners), id = BigInt(X.quests.length + 1), model = R.pick(G.MODELS), rc = R.bytes(32);
  const q = pdaOf(resolverP.programId, 'question', creator.kp.publicKey, u64(id)), reveal = pdaOf(resolverP.programId, 'reveal', q, sub.kp.publicKey);
  const open = (await slotNow()) - 30, challenge = 6;
  let res = await act('resolver create+reveal', [await resolverP.methods.createQuestion(new BN(id.toString()), [...rc], [...sha256(Buffer.from(model))], 0, 0, new BN(open), new BN(challenge), 'YES', 'NO').accountsPartial({ creator: creator.kp.publicKey, question: q, systemProgram: SystemProgram.programId }).instruction()], [creator.kp]);
  if (!res.ok) return; X.quests.push(q);
  res = await act('resolver open_reveal', [await resolverP.methods.openReveal().accountsPartial({ submitter: sub.kp.publicKey, question: q, reveal, systemProgram: SystemProgram.programId }).instruction()], [sub.kp]); if (!res.ok) return;
  const salt = R.bytes(32), yes = Buffer.from('{"text":"YES"}'), no = Buffer.from('{"text":"NO"}'), both = Buffer.from('{"text":"YES or NO"}');
  const now = await slotNow();
  const variants = [[yes, now - 2], [no, now - 6], [no, now - 1], [both, now - 3], [yes, open - 5], [yes, now - 6]].map(([resp, after]) => ({ resp, r: { model_reported: model, request_commit: rc, after_slot: BigInt(after), flags: 2, response_commit: RESP(salt, resp) } }));
  const b = await postBatch(X, n, { plant: variants.map(v => v.r) }); if (!b) return;
  let rec = null, first = null;
  for (const i of R.shuffle([...variants.keys()]).slice(0, 4)) {
    const v = variants[i], staged = R.bool(0.85) ? v.resp : yes;
    await act('resolver stage', [await resolverP.methods.stage(0, staged).accountsPartial({ submitter: sub.kp.publicKey, reveal }).instruction()], [sub.kp]);
    const proof = M.inclusionPath(i, b.tree);
    res = await act('resolver submit', [await resolverP.methods.submit([...salt], C.encodeReceipt(b.receipts[i]), proof.map(x => [...x]), null).accountsPartial({ submitter: sub.kp.publicKey, question: q, reveal, apostille: PIDK, config: K.config, notary: K.notary(n.key.pub), batchLog: n.log, epoch: null }).instruction()], [sub.kp]);
    W.slot = res.slot ?? W.slot;
    const mv = W.verify(b.receipts[i], proof);
    const word = m => contains(staged, Buffer.from(m), true);
    const ans = word('YES') && !word('NO') ? 1 : word('NO') && !word('YES') ? 2 : 0;
    const key = mv.ok ? [BigInt(mv.data.after_slot), mv.data.leaf] : null;
    const why = first !== null && W.slot > first + challenge ? 'closed' : !mv.ok ? 'verify ' + mv.err : mv.data.request_commit !== hx(rc) ? 'request' : mv.data.model_reported_hash !== hx(sha256(Buffer.from(model))) ? 'policy'
      : key[0] < BigInt(open) ? 'too early' : hx(RESP(salt, staged)) !== mv.data.response_commit ? 'commit' : ans === 0 ? 'ambiguous'
      : rec && !(key[0] < rec[0] || (key[0] === rec[0] && key[1] < rec[1])) ? 'not earlier' : null;
    agree('A resolver submit records ⇔ earliest valid sealed answer', res, why ? { ok: false, err: why } : { ok: true }, `variant ${i}`);
    if (res.ok) { rec = key; first ??= res.slot; const qa = await resolverP.account.question.fetch(q, 'confirmed'); check('R answer = marker of the earliest sealed answer', qa.answer === ans, `${qa.answer} vs ${ans}`); tally(X.stats, 'resolver answer recorded'); }
  }
}

/* ------------------------------------------------------------------ comparisons */
async function compareAll(X, where) {
  const { W } = X;
  for (const t of X.tabs) {
    const mt = W.tabs.get(t.modelId), h = await held(t.addr);
    if (mt.closed) { check('L1 closed tab account is gone', h === null, `${where}: tab ${t.id} holds ${h}`); continue; }
    const a = await program.account.tab.fetch(t.addr, 'confirmed');
    check('L1 tab lamports = rent + deposit − settled (= model)', h === mt.balance && big(a.deposit) - big(a.settled) === mt.balance, () => `${where}: tab ${t.id} held ${h} model ${mt.balance}`);
    // the meter slots: which notaries hold one, and each counter, = model (settle, reserve, free_meter)
    const chainSlots = a.meters.filter(x => x.notary !== 0).map(x => x.notary).sort((p, q) => p - q);
    const modelSlots = [...mt.meters.keys()].map(k => X.notaries.find(n => hx(n.key.pub) === k)?.index + 1).sort((p, q) => p - q);
    check('R3 meter slots = model', JSON.stringify(chainSlots) === JSON.stringify(modelSlots), () => `${where}: tab ${t.id} chain ${chainSlots} model ${modelSlots}`);
    for (const x of a.meters.filter(x => x.notary !== 0)) {
      const n = X.notaries.find(n => n.index + 1 === x.notary); if (!n) continue; const k = hx(n.key.pub);
      const ok = big(x.paid) === (mt.meters.get(k) ?? 0n) && big(x.exempt) === (mt.exempts?.get(k) ?? 0n) && (!HAS.reserve || (big(x.reserved) === (mt.res?.get(k)?.reserved ?? 0n) && big(x.charged) === (mt.res?.get(k)?.charged ?? 0n)));
      check('S4 meter counters = model (paid, exempt' + (HAS.reserve ? ', reserved, charged' : '') + ')', ok, () => `${where}: tab ${t.id} notary ${x.notary}: chain ${x.paid}/${x.exempt}/${x.reserved}/${x.charged}`);
    }
    check('S3 spent_today ≤ daily_cap', big(a.spentToday) <= big(a.dailyCap), `${where}`);
  }
  const pw = await held(K.pool(1)), pf = await held(K.pool(2)), pt = await held(K.pool(3));
  check('L1 witness pool = model', pw === W.pool.witness, () => `${where}: chain ${pw} model ${W.pool.witness}`);
  check('L1 Fidelity Fund = model', pf === W.pool.fidelity, () => `${where}: chain ${pf} model ${W.pool.fidelity}`);
  check('L1 treasury = model', pt === W.pool.treasury, () => `${where}: chain ${pt} model ${W.pool.treasury}`);
  const owed = big((await program.account.pool.fetch(K.pool(1), 'confirmed')).owed);
  const cfg = await program.account.config.fetch(K.config, 'confirmed');
  check('A2-02 Config.calls_exempt = exempt calls admitted (dropped ones never counted)', big(cfg.counters.callsExempt) === (W.exemptAdmitted ?? 0n), () => `${where}: chain ${cfg.counters.callsExempt} model ${W.exemptAdmitted} (dropped ${W.exemptDropped})`);
  check('L3 witness pool owed = model earnings', owed === W.witnessAllocated, () => `${where}: owed ${owed} model ${W.witnessAllocated}`);
  for (const n of X.notaries) {
    const a = await program.account.notary.fetch(K.notary(n.key.pub), 'confirmed'), mn = W.notary(n.key.pub);
    check('N status = model', STATUS[a.status] === mn.status, () => `${where}: chain ${STATUS[a.status]} model ${mn.status}`);
    check('L5 notary bond = model', big(a.bond) === mn.bond, () => `${where}: bond ${a.bond} model ${mn.bond}`);
    check('L6 notary ops earnings = model', big(a.opsEarned) === mn.income, () => `${where}: ops ${a.opsEarned} model ${mn.income}`);
    check('L5 notary lamports = rent + bond + ops earnings', (await held(K.notary(n.key.pub))) === mn.bond + mn.income, `${where}`);
    if (mn.status === 'proposed') check('N vouch weight = model', big(a.vouchWeight) === mn.weight && a.vouchN === mn.vouches.length, () => `${where}: ${a.vouchN}/${a.vouchWeight} vs ${mn.vouches.length}/${mn.weight}`);
    check('L3 witness_accrued = model', big(a.witnessAccrued) === mn.witnessAccrued, () => `${where}: ${a.witnessAccrued} vs ${mn.witnessAccrued}`);
  }
  for (const w of X.wits) {
    const mw = W.witnesses.get(hx(w.kp.publicKey.toBuffer())), info = await conn.getAccountInfo(K.witness(w.kp.publicKey), 'confirmed');
    if (mw.closed) { check('L1 a closed witness account is gone', !info, `${where}`); continue; }
    const a = await program.account.witness.fetch(K.witness(w.kp.publicKey), 'confirmed');
    check('L3 witness earnings = model', big(a.earned) === mw.earned, () => `${where}: ${a.earned} vs ${mw.earned}`);
    check('L5 witness lamports = rent + bond', (await held(K.witness(w.kp.publicKey))) === mw.bond && big(a.bond) === mw.bond, `${where}`);
    check('W leave_at = model', (big(a.leaveAt) === 0n) === (mw.leaveAt === null) && (mw.leaveAt === null || big(a.leaveAt) === BigInt(mw.leaveAt)), () => `${where}: ${a.leaveAt} vs ${mw.leaveAt}`);
  }
  for (const o of X.owners) {
    const info = await conn.getAccountInfo(K.holder(o.kp.publicKey), 'confirmed'), mh = W.holders.get(o.key);
    check('X holder record exists ⇔ model', !!info === !!mh, `${where}`);
    if (info && mh) {
      const a = await program.account.holder.fetch(K.holder(o.kp.publicKey), 'confirmed'), t = X.tabs.find(t => t.modelId === mh.tab);
      check('X holder tab and until = model', a.tab.equals(t.addr) && big(a.untilSlot) === BigInt(mh.until), () => `${where}: until ${a.untilSlot} vs ${mh.until}`);
      check('X holder used today = model', mh.day === -1 ? a.usedToday === 0 : (big(a.day) !== BigInt(mh.day) || BigInt(a.usedToday) === mh.used), () => `${where}: ${a.usedToday}@${a.day} vs ${mh.used}@${mh.day}`);
      check('L1 holder lamports = rent', (await held(K.holder(o.kp.publicKey))) === 0n, `${where}`);
    }
  }
  for (const m of X.meas) {
    const a = await program.account.measurement.fetch(K.measurement(m.digest), 'confirmed');
    check('M measurement status = model', ['proposed', 'active', 'retired'][a.status] === W.measurements.get(hx(m.digest)).status, `${where}`);
  }
  if (HAS.iface) for (const n of X.notaries) {   // NotaryStatus v1 (CONTRACT §3): the read-only notary_status return data = model
    const r = await tx([await program.methods.notaryStatus().accountsPartial({ notary: K.notary(n.key.pub) }).instruction()], [admin], { simulate: true });
    if (!check('I2 notary_status answers', r.ok && r.returnData?.programId === PIDK.toBase58(), r.err)) continue;
    const raw = Buffer.from(r.returnData.data[0], 'base64');
    check('I2 NotaryStatus v1: 79 bytes, version 1', raw.length === 79 && raw[0] === 1, `${raw.length} B v${raw[0]}`);
    const d = C.readFixed(C.NOTARY_STATUS_V1, raw), md = W.notaryStatus(n.key.pub);
    for (const [name] of C.NOTARY_STATUS_V1.fields) check(`I2 NotaryStatus ${name} = model`, String(d[name]) === String(md[name]), () => `${where}: ${name} chain ${d[name]} model ${md[name]} (${md.status})`);
  }
  for (const msg of W.invariants()) bad('model invariant', `${where}: ${msg}`);
}

/* ------------------------------------------------------------------ directed scenarios (once per world, inside the walk) */
/** grade A end to end: an active measurement, eligible vouches (one genesis while genesis_required), the notice, activation; one
 *  activation attempt before the quorum is complete */
async function scenarioGradeA(X) {
  const { W, R } = X;
  let m = X.meas.find(m => W.measurements.get(hx(m.digest)).status === 'active');
  if (!m) {
    m = X.meas.find(m => W.measurements.get(hx(m.digest)).status === 'proposed');
    if (!m) { await proposeMeasurement(X); m = X.meas.at(-1); }
    await waitSlot(W.measurements.get(hx(m.digest)).activeAfter + 1);
    const res = await act('activate_measurement', [await program.methods.activateMeasurement().accountsPartial({ measurement: K.measurement(m.digest) }).instruction()], [X.cranker]);
    W.slot = res.slot ?? W.slot; agree('A activate_measurement (notice)', res, W.activateMeasurement(m.digest));
  }
  const n = await proposeNotary(X, R.pick([1, 2]), m.digest); if (!n.ok) return;
  const elig = X.wits.filter(w => { const mw = W.witnesses.get(hx(w.kp.publicKey.toBuffer())); return !mw.closed && mw.leaveAt === null && mw.bond >= MP.vouchMinBond; });
  if (W.genesisRequired && elig.length && !elig.some(w => W.witnesses.get(hx(w.kp.publicKey.toBuffer())).genesis)) await setGenesis(X, elig[0]);
  const order = R.shuffle(elig);
  if (order.length) await vouch(X, n, order[0]);
  await waitSlot(W.slot + MP.notaryDelay + 1);
  await activateNotary(X, n);   // usually NoQuorum here
  for (const w of order.slice(1)) { if (W.notary(n.key.pub).status !== 'proposed') break; await vouch(X, n, w); }
  if (W.notary(n.key.pub).status === 'proposed') await activateNotary(X, n);
  tally(X.stats, `grade A scenario: ${W.notary(n.key.pub).status}`);
}
/** a notary retired straight from proposed (never activated) tries to settle a tab and draw */
async function scenarioRetiredProposed(X) {
  const { W, R } = X;
  const n = await proposeNotary(X, 0); if (!n.ok) return;
  const res = await act('retire_notary', [await program.methods.retireNotary().accountsPartial({ admin: admin.publicKey, config: K.config, notary: K.notary(n.key.pub), witnessPool: K.pool(1), treasury: K.pool(3) }).instruction()], [admin]);
  W.slot = res.slot ?? W.slot; agree('A retire_notary (proposed)', res, W.retireNotary(n.key.pub));
  if (!openTabs(X).some(t => W.tabs.get(t.modelId).minGrade === 0 && W.tabs.get(t.modelId).balance >= MP.feePerCall)) await openTab(X, R.pick(X.owners), { minGrade: 0, dep: 40_000_000n, cap: 20_000_000n });
  const t = R.pick(openTabs(X).filter(t => W.tabs.get(t.modelId).minGrade === 0 && W.tabs.get(t.modelId).balance >= MP.feePerCall)); if (!t) { note('retired-from-proposed scenario: no tab to settle'); return; }
  for (let i = 0; i < 3; i++) await settle(X, t, n);
}

/** one witness key vouches, leaves, takes its bond back, registers again (a new index) and vouches again for the same proposed notary */
async function scenarioRevouch(X) {
  const { W, R } = X;
  let m = X.meas.find(m => W.measurements.get(hx(m.digest)).status !== 'retired');
  if (!m) { await proposeMeasurement(X); m = X.meas.at(-1); }
  const n = await proposeNotary(X, 1, m.digest); if (!n.ok) return;
  const w = X.wits.find(w => { const mw = W.witnesses.get(hx(w.kp.publicKey.toBuffer())); return !mw.closed && mw.leaveAt === null && mw.bond >= MP.vouchMinBond && (mw.genesis || W.slot >= mw.registered + MP.vouchAge); });
  if (!w) { note('revouch scenario: no eligible witness'); return; }
  await vouch(X, n, w);
  const w8 = W.notary(n.key.pub).weight;
  let res = await act('request_leave', [await program.methods.requestLeave().accountsPartial({ key: w.kp.publicKey, config: K.config, witness: K.witness(w.kp.publicKey) }).instruction()], [w.kp]);
  W.slot = res.slot ?? W.slot; agree('A request_leave', res, W.requestLeave(w.kp.publicKey.toBuffer()));
  await waitSlot(W.witnesses.get(hx(w.kp.publicKey.toBuffer())).leaveAt + 1);
  res = await act('close_witness (key)', [await program.methods.closeWitness().accountsPartial({ authority: w.kp.publicKey, config: K.config, witness: K.witness(w.kp.publicKey), owner: w.owner, witnessPool: K.pool(1) }).instruction()], [w.kp]);
  W.slot = res.slot ?? W.slot; agree('A close_witness by key (leave_at + witness_unbond)', res, W.closeWitness(w.kp.publicKey.toBuffer()));
  await registerWitness(X, { bond: 40_000_000n, owner: w.owner, kp: w.kp });
  await setGenesis(X, w);   // skips vouch_age (or wait it out when the genesis rule ended)
  if (!W.genesisRequired) await waitSlot(W.slot + MP.vouchAge + 1);
  const ix = await program.methods.vouchNotary().accountsPartial({ key: w.kp.publicKey, config: K.config, witness: K.witness(w.kp.publicKey), notary: K.notary(n.key.pub) }).instruction();
  res = await act('vouch_notary (same key again)', [ix], [w.kp]); W.slot = res.slot ?? W.slot;
  const mm = W.vouch(n.key.pub, w.kp.publicKey.toBuffer());
  if (res.ok && !mm.ok) {
    const a = await program.account.notary.fetch(K.notary(n.key.pub), 'confirmed');
    finding('FZ-14', `one witness key vouched twice for one proposed notary (vouch, leave, bond back, re-register with a new index, vouch): vouch_n ${a.vouchN}, weight ${a.vouchWeight} (model ${w8} after the first)`);
    const mn = W.notary(n.key.pub), mw = W.witnesses.get(hx(w.kp.publicKey.toBuffer()));
    mn.vouches.push(hx(w.kp.publicKey.toBuffer()) + ':again'); mn.weight += mw.bond < MP.vouchWeightCap ? mw.bond : MP.vouchWeightCap; mn.genesisVouch ||= mw.genesis;
  } else agree('A vouch_notary by the same key after re-registering', res, mm);
}

/** directed economics: a busy notary's bond fills to bond_target from settles, then ops earnings, drawn; it retires, its bond comes
 *  back only after unbond_slots. AP-13: one bag moved between two wallets makes both owners exempt, each under its own quota. */
async function settleTo(X, t, n, m) {   // a settle with exact cumulative counts (no randomness), mirrored in the model
  const { W } = X;
  const a = await program.account.tab.fetch(t.addr, 'confirmed'), gen = big(a.openedSlot), mr = Buffer.alloc(32, 7);
  if (HAS.reserve && !m.noReserve && W.unspent(t.modelId, n.key.pub) < MP.maxSettle) await reserve(X, t, n, (W.tabs.get(t.modelId).res?.get(hx(n.key.pub))?.reserved ?? 0n) + (W.tabs.get(t.modelId).balance - [...(W.tabs.get(t.modelId).res?.values() ?? [])].reduce((a, r) => a + r.reserved - r.charged, 0n)));
  const msg = C.settleMsg(PID, DOMAIN, t.addr.toBuffer(), gen, m.paid, m.exempt, 0n, 0n, mr);
  let b = program.methods.settle(new BN(m.paid.toString()), new BN(m.exempt.toString()), new BN(0), new BN(0), [...mr])
    .accountsPartial({ config: K.config, notary: K.notary(n.key.pub), tab: t.addr, witnessPool: K.pool(1), fidelity: K.pool(2), treasury: K.pool(3), instructions: IXS });
  if (m.exempt > 0n) b = b.remainingAccounts([{ pubkey: K.holder(t.owner.kp.publicKey), isSigner: false, isWritable: true }]);
  const res = await act(`settle (${W.notary(n.key.pub).status}${m.exempt ? ', exempt' : ''})`, [ed(n.key.pub, msg, C.sign(n.key, msg)), await b.instruction()], [admin]);
  W.slot = res.slot ?? W.slot;
  const mm = W.settleX(n.key.pub, t.modelId, { paid: m.paid, exempt: m.exempt, tin: 0n, tout: 0n }, gen, m.exempt > 0n ? t.owner.key : null);
  agree(`A settle (${m.label})`, res, mm, `paid ${m.paid} exempt ${m.exempt}`);
  return res.ok && mm.ok ? mm : null;
}
/** A2-04/A2-16/A2-05/A2-07/A2-02 directed: two notaries share one tab, each only within its own reservation; a third reserves only what
 *  is free; exempt calls without a holder are dropped while the paid part settles; a retired notary settles inside its window (witness
 *  share to the treasury), not after it; free_meter after the window releases its unspent reservation, which another notary then takes. */
async function scenarioReserve(X) {
  const { W, R } = X;
  const a = X.busy[0];
  const b = await proposeNotary(X, 0); if (!b.ok) return;
  await waitSlot(W.slot + MP.notaryDelay + 1); if (!(await activateNotary(X, b))) return;
  const c = X.notaries.find(n => n !== a && n !== b && W.notary(n.key.pub).status === 'active' && W.notary(n.key.pub).grade >= 0) ?? null;
  await openTab(X, R.pick(X.owners), { minGrade: 0, dep: 40_000_000n, cap: 40_000_000n });
  const t = X.tabs.at(-1); if (!t || W.tabs.get(t.modelId).closed) return;
  await reserve(X, t, a, 25_000_000n);
  await reserve(X, t, b, 15_000_001n);            // one lamport more than is free: NoAllowance
  await reserve(X, t, b, 15_000_000n);
  if (c) await reserve(X, t, c, 1_000_000n);     // nothing free left: NoAllowance
  await settleTo(X, t, a, { paid: 40n, exempt: 3n, label: 'A beyond its reservation (+3 exempt, no holder)', noReserve: true });   // 25 of 40, exempt dropped
  await settleTo(X, t, b, { paid: 10n, exempt: 0n, label: 'B within its reservation', noReserve: true });
  const before = await held(K.pool(3));
  let res = await act('retire_notary', [await program.methods.retireNotary().accountsPartial({ admin: admin.publicKey, config: K.config, notary: K.notary(b.key.pub), witnessPool: K.pool(1), treasury: K.pool(3) }).instruction()], [admin]);
  W.slot = res.slot ?? W.slot; agree('A retire_notary (reserve scenario)', res, W.retireNotary(b.key.pub));
  await settleTo(X, t, b, { paid: 14n, exempt: 0n, label: 'B retired, inside retire_settle_slots', noReserve: true });
  await freeMeter(X, t, b);                         // too early: NotaryState
  await waitSlot(W.notary(b.key.pub).retiredSlot + MP.retireSettleSlots + 2);
  await settleTo(X, t, b, { paid: 15n, exempt: 0n, label: 'B retired, after retire_settle_slots', noReserve: true });
  await freeMeter(X, t, b);                         // releases B's last unspent million
  if (c) await reserve(X, t, c, 1_000_000n);       // now free
  tally(X.stats, 'reserve scenario done'); void before;
}
async function scenarioEcon(X) {
  const { W, R } = X; const n = X.busy[1], o = X.owners[3];
  await openTab(X, o, { minGrade: 0, dep: 1_500_000_000n, cap: 1_500_000_000n });
  const t = X.tabs.at(-1); if (!t || W.tabs.get(t.modelId).closed) { note('econ: no tab'); return; }
  let paid = 0n;
  for (let i = 0; i < 9; i++) { paid += 30n; const m = await settleTo(X, t, n, { paid, exempt: 0n, label: 'bond fill' }); if (m?.toBond > 0n) tally(X.stats, 'bond accrued from settle'); }
  const mn = W.notary(n.key.pub);
  check('B1 the bond stops at bond_target, the rest is ops earnings', mn.bond === MP.bondTarget && mn.income > 0n, () => `bond ${mn.bond} income ${mn.income}`);
  const amt = mn.income / 2n, before = await lamports(n.opsPayer.publicKey);
  let res = await act('draw_ops', [await program.methods.drawOps(new BN(amt.toString())).accountsPartial({ opsPayer: n.opsPayer.publicKey, config: K.config, notary: K.notary(n.key.pub) }).instruction()], [n.opsPayer]);
  W.slot = res.slot ?? W.slot; let mm = W.drawOps(n.key.pub, amt); agree('A draw_ops (active)', res, mm);
  if (res.ok) { check('L1 draw_ops pays exactly the amount', (await lamports(n.opsPayer.publicKey)) - before + res.fee === amt, 'ops delta'); tally(X.stats, 'ops drawn'); }
  await probe('draw_ops above the earnings', [await program.methods.drawOps(new BN((W.notary(n.key.pub).income + 1n).toString())).accountsPartial({ opsPayer: n.opsPayer.publicKey, config: K.config, notary: K.notary(n.key.pub) }).instruction()], [n.opsPayer]);
  await probe('draw_ops by another key', [await program.methods.drawOps(new BN(1)).accountsPartial({ opsPayer: X.cranker.publicKey, config: K.config, notary: K.notary(n.key.pub) }).instruction()], [X.cranker]);
  res = await act('retire_notary', [await program.methods.retireNotary().accountsPartial({ admin: admin.publicKey, config: K.config, notary: K.notary(n.key.pub), witnessPool: K.pool(1), treasury: K.pool(3) }).instruction()], [admin]);
  W.slot = res.slot ?? W.slot; agree('A retire_notary (busy)', res, W.retireNotary(n.key.pub));
  const wb = async label => {
    const b0 = await lamports(n.opsPayer.publicKey);
    const r = await act('withdraw_bond', [await program.methods.withdrawBond().accountsPartial({ opsPayer: n.opsPayer.publicKey, config: K.config, notary: K.notary(n.key.pub) }).instruction()], [n.opsPayer]);
    W.slot = r.slot ?? W.slot; const m2 = W.withdrawBond(n.key.pub); agree(`A withdraw_bond (${label})`, r, m2);
    if (r.ok && m2.ok) { check('L1 withdraw_bond pays the ops payer exactly the bond', (await lamports(n.opsPayer.publicKey)) - b0 + r.fee === m2.amount, 'ops delta'); tally(X.stats, 'bond withdrawn'); }
  };
  await wb('before unbond_slots');
  // a final settle by the retired notary (it served these calls while active): allowed by the model's OPEN(20)
  paid += 5n; await settleTo(X, t, n, { paid, exempt: 0n, label: 'retired, final' });
  await waitSlot(W.notary(n.key.pub).retiredSlot + MP.unbondSlots + 1);
  await wb('after unbond_slots');
  res = await act('draw_ops', [await program.methods.drawOps(new BN(1)).accountsPartial({ opsPayer: n.opsPayer.publicKey, config: K.config, notary: K.notary(n.key.pub) }).instruction()], [n.opsPayer]);
  W.slot = res.slot ?? W.slot; agree('A draw_ops (retired)', res, W.drawOps(n.key.pub, 1n));
  X.busy = [X.busy[0]];
  // AP-13: one bag, two wallets
  const [a, c] = [X.owners[0], X.owners[2]];
  for (const own of [a, c]) await openTab(X, own, { minGrade: 0, dep: 50_000_000n, cap: 50_000_000n });
  const ta = X.tabs.filter(x => x.owner === a).at(-1), tc = X.tabs.filter(x => x.owner === c).at(-1);
  if (!ta || !tc) { note('econ: AP-13 tabs not opened'); return; }
  const refresh = async (t, src) => {
    const bal = await conn.getTokenAccountBalance(src.ata, 'confirmed').then(x => BigInt(x.value.amount) / WHOLE).catch(() => 0n);
    const r = await act('refresh_exempt (owner)', [await program.methods.refreshExempt().accountsPartial({ payer: t.owner.kp.publicKey, config: K.config, tab: t.addr, holder: K.holder(t.owner.kp.publicKey), tokenAccount: src.ata, systemProgram: SystemProgram.programId }).instruction()], [t.owner.kp]);
    W.slot = r.slot ?? W.slot; const m2 = W.refreshExempt(t.modelId, { accountOwner: src.key, mintOk: true, whole: bal, signer: t.owner.key });
    agree('A refresh_exempt (AP-13 scenario)', r, m2, `whole ${bal}`);
    if (r.ok && m2.ok && m2.fresh) (X.holderPayers ||= new Map()).set(t.owner.key, t.owner.kp.publicKey);
    return r.ok;
  };
  const bag = await conn.getTokenAccountBalance(a.ata, 'confirmed').then(x => BigInt(x.value.amount)).catch(() => 0n);
  if (bag / WHOLE < MP.holderMin) { note('econ: owner 0 lost its bag in the walk'); return; }
  await refresh(ta, a);
  await spl.transfer(conn, a.kp, a.ata, c.ata, a.kp, bag, [], { commitment: 'confirmed' }); tally(X.stats, 'bag moved between wallets');
  await refresh(tc, c);
  await refresh(ta, a);   // the first wallet no longer holds the bag: refused
  const day = () => Math.floor(W.slot / MP.daySlots);
  const exA = W.tabs.get(ta.modelId).exempts?.get(hx(X.busy[0].key.pub)) ?? 0n, exC = W.tabs.get(tc.modelId).exempts?.get(hx(X.busy[0].key.pub)) ?? 0n;
  const d0 = day();
  const ma = await settleTo(X, ta, X.busy[0], { paid: 0n, exempt: exA + 4n, label: 'AP-13 first wallet' });
  const mc = await settleTo(X, tc, X.busy[0], { paid: 0n, exempt: exC + 4n, label: 'AP-13 second wallet' });
  if (ma && mc && day() === d0) tally(X.stats, 'AP-13: two owners exempt with one bag');
  await settleTo(X, tc, X.busy[0], { paid: 0n, exempt: exC + 4n + BigInt(MP.exemptQuota), label: 'over the per-owner quota' });
  // the first wallet's exemption runs out at until_slot + day_slots
  const h = W.holders.get(a.key); await waitSlot(h.until + MP.daySlots + 1);
  await settleTo(X, ta, X.busy[0], { paid: 0n, exempt: (W.tabs.get(ta.modelId).exempts?.get(hx(X.busy[0].key.pub)) ?? 0n) + 1n, label: 'after until_slot + day_slots' });
}

/* ------------------------------------------------------------------ the walk */
async function walk(X, steps) {
  const { W, R } = X;
  for (let s = 0; s < steps; s++) {
    step = s;
    if (fs.existsSync('/Users/artem/Desktop/sol/_x/flagship3/STOP')) { note('STOP file: halting'); break; }
    const live = X.notaries.filter(n => W.notary(n.key.pub).status === 'active');
    const k = R.int(24);
    try {
      if (s === Math.floor(steps / 3)) await scenarioRetiredProposed(X);
      if (s === Math.floor(steps / 2)) await scenarioGradeA(X);
      if (HAS.reserve && (s === Math.floor(steps / 5) || s === Math.floor(steps * 2 / 3))) await scenarioReserve(X);
      if (k >= 20) { if (k <= 22) await tabLife(X); else { const n = R.pick(X.notaries.filter(n => n.batches.length)); if (n) { const b = R.pick(n.batches); await verifyOne(X, n, b, R.int(b.size)); } } }
      else if (k <= 2 && live.length) { const n = R.bool(0.6) && live.includes(X.notaries[0]) ? X.notaries[0] : R.pick(live); await postBatch(X, n); }
      else if (k === 3) { const n = R.pick(X.notaries.filter(n => n.batches.length)); if (n) { const b = R.pick(n.batches.slice(-4)); const w = R.pick(X.wits); if (!b.cosigners.includes(hx(w.kp.publicKey.toBuffer()))) await cosign(X, n, b, w); } }
      else if (k <= 6) await tabLife(X);
      else if (k <= 8) await holderLife(X);
      else if (k <= 10) await witnessLife(X);
      else if (k === 11) await measurementLife(X);
      else if (k <= 13) await notaryLife(X);
      else if (k === 14) { if (s > steps / 4) await faultLife(X); }
      else if (k === 15) await bountyLife(X);
      else if (k === 16) await treasuryLife(X);
      else if (k === 17) await resolverLife(X);
      else if (k === 18) { const n = R.pick(X.notaries.filter(n => n.batches.length)); if (n) { const b = R.pick(n.batches); await verifyOne(X, n, b, R.int(b.size)); } }
      else { const n = R.pick(X.notaries.filter(n => W.notary(n.key.pub).status === 'retired' && n.batches.length)); if (n) { const b = R.pick(n.batches); await verifyOne(X, n, b, R.int(b.size)); } else await notaryLife(X); }
    } catch (e) { bad('X exception', (e.stack || e.message).split('\n').slice(0, 3).join(' | ')); }
    if (s % 10 === 9 || s === steps - 1) await compareAll(X, `step ${s}`);
  }
}

/* ------------------------------------------------------------------ the wind-down: program/wind-down.mjs, one run, from this state */
async function windDown(X, { expectBlocked = false } = {}) {
  const { W, R } = X; step = 'wind-down';
  // who gets what, from the model plus the runtime's rent (never from the accounts' own lamports)
  const exp = new Map(); const add = (pk, v) => { const k = pk.toBase58(); exp.set(k, (exp.get(k) || 0n) + v); };
  const rentOf = async addr => { const i = await conn.getAccountInfo(addr, 'confirmed'); return i ? rent(i.data.length) : 0n; };
  for (const t of openTabs(X)) add(t.owner.kp.publicKey, W.tabs.get(t.modelId).balance + await rentOf(t.addr));
  for (const w of X.wits) { const mw = W.witnesses.get(hx(w.kp.publicKey.toBuffer())); if (!mw.closed) add(w.owner, mw.earned + mw.bond + await rentOf(K.witness(w.kp.publicKey))); }
  for (const o of X.owners) if (W.holders.has(o.key)) add(X.holderPayers?.get(o.key) ?? X.cranker.publicKey, await rentOf(K.holder(o.kp.publicKey)));
  for (const n of X.notaries) {
    const mn = W.notary(n.key.pub);
    for (const e of mn.epochs.keys()) add(X.epochPayers?.get(`${hx(n.key.pub)}:${e}`) ?? X.cranker.publicKey, await rentOf(K.epoch(n.key.pub, e)));
    add(n.opsPayer.publicKey, mn.bond + mn.income);
    add(admin.publicKey, await rentOf(K.notary(n.key.pub)) + await rentOf(n.log));
  }
  for (const m of X.meas) add(admin.publicKey, await rentOf(K.measurement(m.digest)));
  let pools = 0n; for (const k of [1, 2, 3]) pools += await rentOf(K.pool(k));
  add(X.dev, pools + (W.pool.witness - W.witnessAllocated) + W.pool.fidelity + W.pool.treasury + await rentOf(K.config));   // the witnesses' earnings went to their owners above
  const before = new Map(); for (const k of exp.keys()) before.set(k, await lamports(new PublicKey(k)));
  // close_begin here (the script sees "closing already begun"), then the doors that must be shut
  const cb = await act('close_begin', [await program.methods.closeBegin().accountsPartial({ admin: admin.publicKey, config: K.config }).instruction()], [admin]);
  check('A close_begin', cb.ok, cb.err); W.closeBegin(); const adminAfterBegin = await lamports(admin.publicKey);
  const o = X.owners[0];
  await probe('open_tab while closing', [await program.methods.openTab(new BN(999_999), new BN(5_000_000), [...Buffer.alloc(32)], new BN(5_000_000), 0).accountsPartial({ owner: o.kp.publicKey, config: K.config, tab: K.tab(o.kp.publicKey, 999_999), systemProgram: SystemProgram.programId }).instruction()], [o.kp]);
  const nk = Keypair.fromSeed(R.bytes(32)); await airdrop(nk.publicKey, 1);
  await probe('register_witness while closing', [await program.methods.registerWitness(nk.publicKey, new BN(20_000_000)).accountsPartial({ key: nk.publicKey, ownerAccount: nk.publicKey, config: K.config, witness: K.witness(nk.publicKey), systemProgram: SystemProgram.programId }).instruction()], [nk]);
  const live = X.notaries.find(n => W.notary(n.key.pub).status === 'active');
  if (live) { const mn = W.notary(live.key.pub), root = G.leafLike(R), hm = C.headMsg(PID, DOMAIN, live.key.pub, mn.nextSeq, 1, root, 0n, 0n);
    await probe('post_batch while closing', [ed(live.key.pub, hm, C.sign(live.key, hm)), await program.methods.postBatch(new BN(mn.nextSeq.toString()), [...root], 1, new BN(0), new BN(0)).accountsPartial({ payer: admin.publicKey, config: K.config, notary: K.notary(live.key.pub), batchLog: live.log, instructions: IXS }).instruction()], [admin]); }
  await probe('close_config before everything is closed', [await program.methods.closeConfig().accountsPartial({ admin: admin.publicKey, config: K.config, witnessPool: K.pool(1), fidelity: K.pool(2), treasury: K.pool(3), dev: X.dev }).instruction()], [admin]);
  // one run of the product script (local RPC, no service keys, the program itself kept for the next world)
  const keysDir = path.join(S, 'nokeys'); fs.mkdirSync(keysDir, { recursive: true });
  const t0 = Date.now();
  const script = process.env.WIND_DOWN || (fs.existsSync(path.join(S, 'script/program/wind-down.mjs')) ? path.join(S, 'script/program/wind-down.mjs') : path.join(ROOT, 'program/wind-down.mjs'));
  const run = spawnSync('node', [script, '--keypair', path.join(S, 'authority.json'), '--url', RPC, '--keys-dir', keysDir, '--keep-program'], { encoding: 'utf8', timeout: 600_000 });
  const log = (run.stdout || '') + (run.stderr || '');
  fs.writeFileSync(path.join(S, `wind-down-${MODE}-${SEED}-${X.tag}.log`), log);
  const left = await conn.getProgramAccounts(PIDK, { dataSlice: { offset: 0, length: 0 }, commitment: 'confirmed' });
  const res = { script: path.relative(path.dirname(S), script), world: X.tag, rc: run.status, seconds: Math.round((Date.now() - t0) / 1000), accountsLeft: left.length, tail: log.trim().split('\n').slice(-4).join(' | ').slice(0, 400) };
  if (expectBlocked) return { ...res, log };
  check('Z wind-down: one run exits 0', run.status === 0, () => `rc ${run.status}: ${res.tail}`);
  check('Z wind-down: the program owns no account', left.length === 0, () => `${left.length} left: ${left.slice(0, 4).map(a => a.pubkey.toBase58()).join(', ')}`);
  // the model closes everything too
  for (const t of openTabs(X)) W.closeTab(t.modelId);
  for (const w of X.wits) W.closeWitness(w.kp.publicKey.toBuffer(), true);
  for (const ow of X.owners) if (W.holders.has(ow.key)) W.closeHolder(ow.key, true);
  for (const n of X.notaries) { for (const e of W.notary(n.key.pub).epochs.keys()) W.closeEpoch(n.key.pub, e); W.closeNotary(n.key.pub); }
  for (const m of X.meas) W.closeMeasurement(m.digest);
  const cc = W.closeConfig(); check('Z model close_config', cc.ok, cc.err);
  for (const msg of W.invariants()) bad('model invariant', `wind-down: ${msg}`);
  // every lamport back: each recipient's delta exactly (the admin pays the fees of the run: they come off its rents)
  let fees = 0n;
  const sigs = await conn.getSignaturesForAddress(admin.publicKey, { until: cb.sig, limit: 1000 }, 'confirmed');
  for (const s of sigs) {   // raw getTransaction, read as v1 (CONTRACT §0); the fee payer is the first account key
    const got = (await fetch(RPC, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'getTransaction', params: [s.signature, { commitment: 'confirmed', maxSupportedTransactionVersion: 1, encoding: 'json' }] }) }).then(r => r.json())).result;
    const keys = got?.transaction?.message?.accountKeys || [];
    if (keys[0] === admin.publicKey.toBase58()) fees += BigInt(got.meta.fee);
  }
  let total = 0n;
  for (const [k, v] of exp) {
    const now = await lamports(new PublicKey(k)), was = k === admin.publicKey.toBase58() ? adminAfterBegin : before.get(k);
    const got = now - was + (k === admin.publicKey.toBase58() ? fees : 0n);
    total += v;
    check('Z every lamport back to whom it belongs', got === v, () => `${k.slice(0, 8)}… got ${got}, expected ${v}${k === X.dev.toBase58() ? ' (dev: pools + config)' : k === admin.publicKey.toBase58() ? ' (admin: notary, BatchLog, measurement rents)' : ''}`);
  }
  res.returned = String(total); res.recipients = exp.size; res.fees = String(fees);
  res.state = { tabs: openTabs(X).length, ...X.stats };
  console.log(`  wind-down ${X.tag}: rc ${run.status}, ${left.length} accounts left, ${res.returned} lamports to ${exp.size} recipients (${res.seconds}s)`);
  return res;
}

/* ------------------------------------------------------------------ runs */
async function snapshotState(X) {
  const { W } = X; const c = s => [...W.notaries.values()].filter(n => n.status === s).length;
  return { notaries: { proposed: c('proposed'), active: c('active'), retired: c('retired'), faulted: c('faulted'), gradeA: [...W.notaries.values()].filter(n => n.grade > 0).length },
    witnesses: { serving: [...W.witnesses.values()].filter(w => !w.closed && w.leaveAt === null).length, leaving: [...W.witnesses.values()].filter(w => !w.closed && w.leaveAt !== null).length, closed: [...W.witnesses.values()].filter(w => w.closed).length },
    tabs: { open: openTabs(X).length, closing: openTabs(X).filter(t => W.tabs.get(t.modelId).closeAt !== null).length }, holders: W.holders.size, measurements: X.meas.length,
    epochs: [...W.notaries.values()].reduce((a, n) => a + n.epochs.size, 0), pools: { witness: String(W.pool.witness), fidelity: String(W.pool.fidelity), treasury: String(W.pool.treasury) },
    owed: String(W.witnessAllocated), bonds: String(W.bonds.notary), ops: String(W.pool.ops), stats: X.stats };
}
console.log(`drive2 ${MODE} seed ${SEED} · program ${PIDK.toBase58()} · snapshot ${snapshot?.binary?.sha256?.slice(0, 12)} · consumer ${!!consumer} treasury ${!!treasuryP} resolver ${!!resolverP}`);
await airdrop(admin.publicKey, 500);
DOMAIN = Buffer.from(anchor.utils.bytes.bs58.decode(await conn.getGenesisHash()));
await waitSlot((await slotNow()) + 20);   // a fresh validator: let blockhashes move first
if (consumer && !consumer.idl.instructions.some(i => i.name === 'claim')) { note('consumer bounty skipped: its API is submit / contest / finish since 225f007 (A2-12 revised), not driven in round 3'); out.programs.consumer = false; }
for (const [p, name] of [[consumer, 'consumer'], [treasuryP, 'treasury'], [resolverP, 'resolver']]) if (p && !(await conn.getAccountInfo(p.programId))?.executable) { note(`${name} is not loaded on this validator: its steps are skipped`); if (name === 'consumer') out.programs.consumer = false; }
if (MODE === 'walk') {
  const X = await initWorld(R0, `walk-${SEED}`); X.worldNo = 0;
  await walk(X, STEPS);
  await compareAll(X, 'end of walk');
  const state = await snapshotState(X);
  out.worlds.push({ tag: X.tag, steps: STEPS, state, windDown: await windDown(X) });
} else if (MODE === 'mid') {
  for (let i = 0; i < WORLDS; i++) {
    const R = rng(`drive2:mid:${SEED}:${i}`);
    const X = await initWorld(R, `mid-${SEED}.${i}`); X.worldNo = i;
    const steps = R.range(30, 90);
    await walk(X, steps);
    await compareAll(X, 'mid-state');
    const state = await snapshotState(X);
    out.worlds.push({ tag: X.tag, steps, state, windDown: await windDown(X) });
  }
} else if (MODE === 'econ') {
  const X = await initWorld(rng(`drive2:econ:${SEED}`), `econ-${SEED}`); X.worldNo = 0;
  await walk(X, 15);
  await scenarioEcon(X);
  await walk(X, 15);
  await compareAll(X, 'end');
  out.worlds.push({ tag: X.tag, steps: 30, state: await snapshotState(X), windDown: await windDown(X) });
} else if (MODE === 'revouch') {
  const X = await initWorld(rng(`drive2:revouch:${SEED}`), `revouch-${SEED}`); X.worldNo = 0;
  await waitSlot(X.W.slot + MP.vouchAge + 2);
  await scenarioRevouch(X);
  await walk(X, 20);
  await compareAll(X, 'end');
  out.worlds.push({ tag: X.tag, steps: 20, state: await snapshotState(X), windDown: await windDown(X) });
} else if (MODE === 'hostile') {
  // (1) FZ-11: witness owners that are not wallets are refused at registration (own witness PDA, the witness pool, a sysvar, the program
  // id, a token account); a wallet is the control. (2) Recipients that turn hostile AFTER they were accepted as wallets: a witness owner,
  // a tab owner (also its holder record's payer) and an epoch's payer each become an executable program (an upgradeable deploy at that
  // address: anyone holding the key can do it), one witness owner is reassigned to another program, one gets data allocated. Then the
  // one-run wind-down from that state: CONTRACT (LAUNCH "Closing", SPEC §14.11) says every account closes and every lamport goes back.
  const R = rng(`drive2:hostile:${SEED}`);
  const X = await initWorld(R, 'hostile'); X.worldNo = 0;
  await walk(X, 15);
  const per = [];
  const kinds = [['own witness PDA', kp => K.witness(kp.publicKey)], ['witness pool', () => K.pool(1)], ['Clock sysvar', () => new PublicKey('SysvarC1ock11111111111111111111111111111111')],
    ['program id', () => PIDK], ['a token account', () => X.owners[0].ata], ['wallet (control)', () => Keypair.generate().publicKey]];
  for (const [name, f] of kinds) {
    const kp = Keypair.fromSeed(R.bytes(32)), owner = f(kp);
    const ok = await registerWitness(X, { bond: 10_000_000n, owner, kp, ownerKind: name.startsWith('wallet') ? 'wallet' : name });
    per.push({ owner: name, registered: ok });
  }
  const dir = path.join(S, 'hostile-keys'); fs.mkdirSync(dir, { recursive: true });
  const keyfile = (kp, name) => { const f = path.join(dir, `${name}.json`); fs.writeFileSync(f, JSON.stringify([...kp.secretKey])); return f; };
  const payerFile = keyfile(X.cranker, 'payer');
  const deploy = (kp, name) => {   // an upgradeable program deployed AT this key's address (the key holder can always do this)
    const r = spawnSync('solana', ['program', 'deploy', '--url', RPC, '--keypair', payerFile, '--program-id', keyfile(kp, name), path.join(S, 'so/consumer.so')], { encoding: 'utf8', timeout: 300_000 });
    return { rc: r.status, out: ((r.stdout || '') + (r.stderr || '')).trim().split('\n').slice(-2).join(' | ').slice(0, 300) };
  };
  const drain = async kp => { const bal = await lamports(kp.publicKey); if (bal > 5000n) { const t = new Transaction().add(SystemProgram.transfer({ fromPubkey: kp.publicKey, toPubkey: X.cranker.publicKey, lamports: Number(bal - 5000n) })); t.feePayer = kp.publicKey; t.recentBlockhash = (await conn.getLatestBlockhash('confirmed')).blockhash; t.sign(kp); await conn.confirmTransaction(await conn.sendRawTransaction(t.serialize()), 'confirmed'); } };
  const sysTx = async (ixs, signers) => { const t = new Transaction().add(...ixs); t.feePayer = signers[0].publicKey; t.recentBlockhash = (await conn.getLatestBlockhash('confirmed')).blockhash; t.sign(...signers); return conn.confirmTransaction(await conn.sendRawTransaction(t.serialize()), 'confirmed'); };
  const late = [];
  // a: a witness owned by a wallet that later becomes an executable program
  { const m = Keypair.fromSeed(R.bytes(32)), kp = Keypair.fromSeed(R.bytes(32));
    if (await registerWitness(X, { bond: 10_000_000n, owner: m.publicKey, kp })) { const d = deploy(m, 'witness-owner-exec'); late.push({ what: 'witness owner made executable (program deployed at it)', kind: 'witness', kp, addr: m.publicKey, deploy: d }); } }
  // b: a witness owner reassigned to another program (still not executable)
  { const m = Keypair.fromSeed(R.bytes(32)), kp = Keypair.fromSeed(R.bytes(32));
    if (await registerWitness(X, { bond: 10_000_000n, owner: m.publicKey, kp })) { await airdrop(m.publicKey, 0.01); await sysTx([SystemProgram.assign({ accountPubkey: m.publicKey, programId: spl.TOKEN_PROGRAM_ID })], [m]).catch(e => note('assign failed: ' + e.message)); late.push({ what: 'witness owner reassigned to the Token program', kind: 'witness', kp, addr: m.publicKey }); } }
  // c: a witness owner with data allocated (system-owned, not empty)
  { const m = Keypair.fromSeed(R.bytes(32)), kp = Keypair.fromSeed(R.bytes(32));
    if (await registerWitness(X, { bond: 10_000_000n, owner: m.publicKey, kp })) { await airdrop(m.publicKey, 0.01); await sysTx([SystemProgram.allocate({ accountPubkey: m.publicKey, space: 64 })], [m]).catch(e => note('allocate failed: ' + e.message)); late.push({ what: 'witness owner with 64 bytes of data allocated', kind: 'witness', kp, addr: m.publicKey }); } }
  // d: a tab owner (it pays its holder record too) that later becomes an executable program
  { const kp = Keypair.fromSeed(R.bytes(32)); await airdrop(kp.publicKey, 3);
    const ata = (await spl.getOrCreateAssociatedTokenAccount(conn, admin, X.mint, kp.publicKey, false, 'confirmed')).address;
    await spl.mintTo(conn, admin, X.mint, ata, admin, 2000n * WHOLE, [], { commitment: 'confirmed' });
    const o = { kp, ata, fata: ata, key: kp.publicKey.toBase58() }; X.owners.push(o);
    await openTab(X, o, { minGrade: 0, dep: 50_000_000n, cap: 50_000_000n });
    const t = X.tabs.at(-1);
    if (t?.owner === o) {
      const r = await act('refresh_exempt (owner)', [await program.methods.refreshExempt().accountsPartial({ payer: kp.publicKey, config: K.config, tab: t.addr, holder: K.holder(kp.publicKey), tokenAccount: ata, systemProgram: SystemProgram.programId }).instruction()], [kp]);
      X.W.slot = r.slot ?? X.W.slot; const m = X.W.refreshExempt(t.modelId, { accountOwner: o.key, mintOk: true, whole: 2000n, signer: o.key }); agree('A refresh_exempt (hostile tab owner)', r, m);
      if (r.ok && m.ok) (X.holderPayers ||= new Map()).set(o.key, kp.publicKey);
      await drain(kp); const d = deploy(kp, 'tab-owner-exec');
      late.push({ what: 'tab owner (and holder payer) made executable', kind: 'tab', tab: t, addr: kp.publicKey, deploy: d });
    } }
  // e: an epoch folded by a key that later becomes an executable program
  { const n = X.notaries.find(n => X.W.notary(n.key.pub).status === 'active');
    if (n) {
      const E = BigInt(MP.epochBatches), mn = X.W.notary(n.key.pub);
      for (let i = 0; mn.nextSeq < (BigInt(mn.epochs.size) + 1n) * E && i < 40; i++) if (!(await postBatch(X, n))) await waitSlot(X.W.slot + MP.batchSlots);   // A2-18 spacing
      const e = BigInt(mn.epochs.size), last = mn.batches.get(e * E + E - 1n);
      if (last) {
        const ek = Keypair.fromSeed(R.bytes(32)); await airdrop(ek.publicKey, 1);
        await waitSlot(Number(last.slot) + MP.cosignWindow + 2);
        const res = await act('fold_epoch (hostile payer)', [await program.methods.foldEpoch(new BN(e.toString())).accountsPartial({ payer: ek.publicKey, config: K.config, notary: K.notary(n.key.pub), batchLog: n.log, epoch: K.epoch(n.key.pub, e), systemProgram: SystemProgram.programId }).instruction()], [ek]);
        X.W.slot = res.slot ?? X.W.slot; agree('A fold_epoch', res, X.W.foldEpoch(n.key.pub, e));
        if (res.ok) { (X.epochPayers ||= new Map()).set(`${hx(n.key.pub)}:${e}`, ek.publicKey); await drain(ek); const d = deploy(ek, 'epoch-payer-exec'); late.push({ what: 'epoch payer made executable', kind: 'epoch', addr: ek.publicKey, notary: n, e, deploy: d }); }
      }
    } }
  for (const l of late) { const i = await conn.getAccountInfo(l.addr, 'confirmed'); l.state = i ? `${i.executable ? 'executable ' : ''}owner ${i.owner.toBase58().slice(0, 8)} data ${i.data.length}` : 'no account'; }
  const wd = await windDown(X, { expectBlocked: true });
  for (const l of late) {
    const target = l.kind === 'witness' ? K.witness(l.kp.publicKey) : l.kind === 'tab' ? l.tab.addr : K.epoch(l.notary.key.pub, l.e);
    const exists = !!(await conn.getAccountInfo(target, 'confirmed'));
    let sim = null;
    if (exists) {
      const ix = l.kind === 'witness' ? await program.methods.closeWitness().accountsPartial({ authority: admin.publicKey, config: K.config, witness: target, owner: l.addr, witnessPool: K.pool(1) }).instruction()
        : l.kind === 'tab' ? await program.methods.closeTab().accountsPartial({ config: K.config, tab: target, owner: l.addr }).instruction()
        : await program.methods.closeEpoch().accountsPartial({ admin: admin.publicKey, config: K.config, epoch: target, payer: l.addr }).instruction();
      sim = await tx([ix], [admin], { simulate: true });
    }
    per.push({ owner: l.what, state: l.state, deploy: l.deploy?.rc ?? null, closedByRun: !exists, close: exists ? (sim.ok ? 'would pass' : sim.err) : 'closed' });
    if (exists) finding('hostile-recipient', `${l.what} (${l.state}): the one-run wind-down cannot close the ${l.kind} it is paid from (${sim?.ok ? 'simulated close passes' : sim?.err}); run rc ${wd.rc}, ${wd.accountsLeft} program accounts left, close_config StillLive`);
  }
  const holderLeft = [...X.owners].filter(o => X.W.holders.has(o.key)).length;
  const ccSim = await tx([await program.methods.closeConfig().accountsPartial({ admin: admin.publicKey, config: K.config, witnessPool: K.pool(1), fidelity: K.pool(2), treasury: K.pool(3), dev: X.dev }).instruction()], [admin], { simulate: true });
  const left = await conn.getProgramAccounts(PIDK, { dataSlice: { offset: 0, length: 0 }, commitment: 'confirmed' });
  if (!late.length || left.length === 0) { check('Z hostile recipients: the run still closes everything', wd.rc === 0 && left.length === 0, `rc ${wd.rc}, ${left.length} left`); }
  out.worlds.push({ tag: X.tag, hostile: per, windDown: { rc: wd.rc, accountsLeft: left.length, tail: wd.tail }, holdersInModel: holderLeft, closeConfigAfter: ccSim.ok ? 'ok' : ccSim.err });
  console.log(JSON.stringify(out.worlds.at(-1), null, 1));
}
out.finished = new Date().toISOString();
fs.mkdirSync(path.join(FUZZ, 'results'), { recursive: true });
fs.writeFileSync(path.join(FUZZ, `results/drive2-${MODE}-${SEED}.json`), JSON.stringify(out, (k, v) => typeof v === 'bigint' ? String(v) : v, 1));
console.log(`\ndrive2 ${MODE} seed ${SEED} · ${out.checks} checks · ${out.unexpected.length} unexpected · findings ${JSON.stringify(Object.fromEntries(Object.entries(out.findings).map(([k, v]) => [k, v.count])))}`);
console.log('accepted', JSON.stringify(out.accepted)); console.log('refused', JSON.stringify(out.refused)); console.log('probes', JSON.stringify(out.probes));
process.exit(out.unexpected.length ? 1 : 0);
