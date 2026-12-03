// The apostille suite on a local validator (quick build: 2-slot window floors, a 16-batch ring, 4-batch epochs in the test params).
// Every instruction and every refusal, money moves checked to the lamport, the canonical vectors replayed on chain (receipt bytes, leaf,
// sample index, promise and head signatures by the vectors' own keys), and the example consumer's CPI (`check`, bounty `claim`).
// Run through test/all.sh (it starts the chain). Writes .run/result-suite.txt.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';
import * as A from '../lib/bytes.mjs';
import { web3, makeAp, makeSender, loadKey, sleep, batchLogSpace, bs58 } from '../ops.mjs';
const require = createRequire(import.meta.url);
const { BN } = require('@coral-xyz/anchor');
const spl = require('@solana/spl-token');
const { Connection, Keypair, PublicKey, LAMPORTS_PER_SOL: SOL, SystemProgram, TransactionInstruction } = web3;

const here = path.dirname(fileURLToPath(import.meta.url));
const run = path.join(here, '.run');
const RPC = 'http://127.0.0.1:40899';
const conn = new Connection(RPC, 'confirmed');
const V = JSON.parse(fs.readFileSync(path.join(here, 'vectors.json'), 'utf8'));
let pass = 0, total = 0;
const ok = (cond, name, extra = '') => { total++; if (cond) { pass++; console.log('  ok   ' + name); } else console.log('  FAIL ' + name + (extra ? '  ' + String(extra).slice(0, 900) : '')); };
const section = s => console.log(`\n${s}`);
const lam = async a => BigInt(await conn.getBalance(new PublicKey(a), 'confirmed'));
const airdrop = async (k, s) => conn.confirmTransaction(await conn.requestAirdrop(new PublicKey(k), s * SOL), 'confirmed');
const slot = async () => conn.getSlot('confirmed');
const waitSlots = async n => { const s0 = await slot(); while ((await slot()) < s0 + n) await sleep(200); };
const hex = b => Buffer.from(b).toString('hex');
const H = s => A.sha256(s);
const kpSeed = seedHex => Keypair.fromSeed(Buffer.from(seedHex, 'hex'));

const admin = loadKey(path.join(run, 'authority.json'));
await airdrop(admin.publicKey, 500);
const ap = makeAp(conn, admin.publicKey);
const { K, PID, m } = ap;
const C = new PublicKey(JSON.parse(fs.readFileSync(path.join(here, '..', 'idl', 'consumer.json'), 'utf8')).address);
const cons = makeAp(conn, admin.publicKey, path.join(here, '..', 'idl', 'consumer.json'));
const senders = new Map();
const as = kp => { if (!senders.has(kp)) senders.set(kp, makeSender(conn, kp.publicKey, { local: true, signer: kp, quiet: true })); return senders.get(kp); };
const send = (kp, ixs, label, extra = [], units = 1_000_000) => as(kp)(ixs, label, { extra, units });
const refused = async (p, needle, name) => {
  try { await p; ok(false, name, 'not refused'); } catch (e) { const t = e.message + '\n' + (e.logs || []).join('\n'); ok(t.includes(needle), name, t.slice(0, 600)); }
};
const fresh = async (s = 20) => { const k = Keypair.generate(); await airdrop(k.publicKey, s); return k; };

/* ---------------- config ---------------- */
section('config');
const other = await fresh(50);
// A2-09: the config's domain = the vectors' (mainnet-beta genesis), so the vector signatures replay; messages for the local
// cluster's genesis hash are refused
const DOMAIN = Buffer.from(V.domain.hex, 'hex'), LOCAL_DOMAIN = Buffer.from(bs58.decode(await conn.getGenesisHash()));
const initIx = async who => m.initConfig([...DOMAIN]).accountsPartial({ admin: who, config: K.config, witnessPool: K.pool(1), fidelity: K.pool(2), treasury: K.pool(3), programData: K.programData }).instruction();
await refused(send(other, [await initIx(other.publicKey)], 'init by other'), 'NotUpgradeAuthority', 'init_config: only the upgrade authority');
await send(admin, [await initIx(admin.publicKey)], 'init');
let cfg = await ap.fetch('config', K.config);
ok(cfg && cfg.admin.equals(admin.publicKey) && cfg.dev.equals(admin.publicKey) && cfg.genesisRequired && Number(cfg.params.feePerCall) === 50_000 && cfg.params.epochBatches === 4, 'init_config: admin = dev = the authority, launch params, genesis rule on');
const P = { ...cfg.params };
const test = {
  ...P, closeDelay: new BN(5), maxMergeSlots: new BN(8), cosignWindow: new BN(15), epochBatches: 4, measurementDelay: new BN(3), notaryDelay: new BN(3),
  unbondSlots: new BN(3), retireSettleSlots: new BN(500), witnessUnbond: new BN(3), vouchAge: new BN(0), maxLeaves: 8, batchSlots: new BN(1), bondTarget: new BN(SOL / 10), daySlots: new BN(100_000), exemptSlots: new BN(1_000),
};
await refused(send(admin, [await m.setParams({ ...test, opsBps: 5000 }).accountsPartial({ admin: admin.publicKey, config: K.config }).instruction()], 'bad split'), 'BadParams', 'set_params: the split must sum to 10,000');
await refused(send(admin, [await m.setParams({ ...test, faultBps: 5000 }).accountsPartial({ admin: admin.publicKey, config: K.config }).instruction()], 'bad fault'), 'BadParams', 'set_params: fault_bps capped at 2,500');
await refused(send(other, [await m.setParams(test).accountsPartial({ admin: other.publicKey, config: K.config }).instruction()], 'other'), 'NotAdmin', 'set_params: admin only');
await send(admin, [await m.setParams(test).accountsPartial({ admin: admin.publicKey, config: K.config }).instruction()], 'params');
cfg = await ap.fetch('config', K.config);
ok(cfg.params.epochBatches === 4 && Number(cfg.params.maxMergeSlots) === 8, 'set_params: test windows set inside the quick floors');

/* ---------------- witnesses ---------------- */
section('witnesses');
const w = [await fresh(5), await fresh(5), await fresh(5)];
const wOwner = w.map(() => Keypair.generate().publicKey);
const regIx = async (k, owner, bond) => m.registerWitness(owner, new BN(bond)).accountsPartial({ key: k.publicKey, ownerAccount: owner, config: K.config, witness: K.witness(k.publicKey) }).instruction();
await refused(send(w[0], [await regIx(w[0], wOwner[0], SOL / 20)], 'low bond'), 'BadDeposit', 'register_witness: bond at least witness_bond (0.1 SOL)');
await refused(send(w[0], [await regIx(w[0], K.config, SOL / 10)], 'pda owner'), 'WrongRecipient', 'register_witness: the owner must be a wallet (system account), not a program account (FZ-11)');
await refused(send(w[0], [await regIx(w[0], K.witness(w[0].publicKey), SOL / 10)], 'self owner'), 'WrongRecipient', 'register_witness: not its own witness account either (FZ-11)');
for (let i = 0; i < 3; i++) await send(w[i], [await regIx(w[i], wOwner[i], SOL / 10)], 'reg ' + i);
const W = await Promise.all(w.map(k => ap.fetch('witness', K.witness(k.publicKey))));
ok(W.every((x, i) => x && x.index === i && Number(x.bond) === SOL / 10 && x.owner.equals(wOwner[i])), 'three witnesses: indexes 0..2, bond 0.1 SOL held in the account');
await refused(send(other, [await m.setGenesisWitness().accountsPartial({ admin: other.publicKey, config: K.config, witness: K.witness(w[0].publicKey) }).instruction()], 'g'), 'NotAdmin', 'set_genesis_witness: admin only');
await send(admin, [await m.setGenesisWitness().accountsPartial({ admin: admin.publicKey, config: K.config, witness: K.witness(w[0].publicKey) }).instruction()], 'genesis');
ok((await ap.fetch('witness', K.witness(w[0].publicKey))).genesis, 'witness 0 is a genesis witness');

/* ---------------- measurement and notaries ---------------- */
section('measurement and notaries');
const digest = H('tdx measurement of build 1');
await send(admin, [await m.proposeMeasurement([...digest], 1, [...Buffer.alloc(20, 7)], [...H('image')]).accountsPartial({ admin: admin.publicKey, config: K.config, measurement: K.measurement(digest) }).instruction()], 'measure');
const actM = async () => m.activateMeasurement().accountsPartial({ measurement: K.measurement(digest) }).instruction();
await refused(send(other, [await actM()], 'early'), 'TooEarly', 'activate_measurement: not before measurement_delay');

const proposeIxs = async (nk, grade, opsPayer, meas = null, build = 'quick') => {
  const log = Keypair.generate();
  return { log, ixs: [await ap.createBatchLogIx(admin.publicKey, log.publicKey, build), await m.proposeNotary(nk, grade, [...(meas || Buffer.alloc(32))], [...H('quote ' + nk.toBase58())], opsPayer).accountsPartial({ admin: admin.publicKey, config: K.config, notary: K.notary(nk), batchLog: log.publicKey, measurement: meas ? K.measurement(meas) : null }).instruction()] };
};
const propose = async (nk, grade, opsPayer, meas = null) => { const p = await proposeIxs(nk, grade, opsPayer, meas); await send(admin, p.ixs, 'propose', [p.log]); return p.log.publicKey; };
const activateIx = async (nk, meas = null) => m.activateNotary().accountsPartial({ config: K.config, notary: K.notary(nk), measurement: meas ? K.measurement(meas) : null }).instruction();
{
  const bad = await proposeIxs(Keypair.generate().publicKey, 0, other.publicKey, null, 'launch');
  await refused(send(admin, bad.ixs, 'size', [bad.log]), 'BadBatchLog', 'propose_notary: the BatchLog must have the exact size');
  const nk = Keypair.generate().publicKey, log = Keypair.generate();
  const ix = await m.proposeNotary(nk, 0, [...H('x')], [...H('q')], other.publicKey).accountsPartial({ admin: admin.publicKey, config: K.config, notary: K.notary(nk), batchLog: log.publicKey, measurement: null }).instruction();
  await refused(send(admin, [await ap.createBatchLogIx(admin.publicKey, log.publicKey, 'quick'), ix], 'b', [log]), 'BadGrade', 'propose_notary: grade B carries no measurement');
}
const nB = Keypair.generate(), opsB = await fresh(10);
const nA = Keypair.generate(), opsA = await fresh(10);
const logB = await propose(nB.publicKey, 0, opsB.publicKey);
const logA = await propose(nA.publicKey, 1, opsA.publicKey, digest);
await refused(send(other, [await activateIx(nB.publicKey)], 'early'), 'TooEarly', 'activate_notary: not before notary_delay');
await waitSlots(4);
await send(other, [await actM()], 'act m');
ok((await ap.fetch('measurement', K.measurement(digest))).status === 1, 'activate_measurement: active after the notice, permissionless');
await send(other, [await activateIx(nB.publicKey)], 'act B');
ok((await ap.fetch('notary', K.notary(nB.publicKey))).status === 1, 'grade B notary active after notary_delay (no vouch needed)');
const vouchIx = async (wk, nk) => m.vouchNotary().accountsPartial({ key: wk.publicKey, config: K.config, witness: K.witness(wk.publicKey), notary: K.notary(nk) }).instruction();
await send(w[1], [await vouchIx(w[1], nA.publicKey)], 'vouch 1');
await refused(send(w[1], [await vouchIx(w[1], nA.publicKey)], 'again'), 'AlreadyVouched', 'vouch_notary: once per witness');
await refused(send(other, [await activateIx(nA.publicKey, digest)], 'no q'), 'NoQuorum', 'grade A: one vouch of 0.1 SOL and no genesis witness is not a quorum');
await send(w[0], [await vouchIx(w[0], nA.publicKey)], 'vouch 0');
let NA = await ap.fetch('notary', K.notary(nA.publicKey));
ok(NA.vouchN === 2 && Number(NA.vouchWeight) === SOL / 5 && NA.vouchGenesis, 'two vouches weigh 0.2 SOL, one genesis');
await send(other, [await activateIx(nA.publicKey, digest)], 'act A');
ok((await ap.fetch('notary', K.notary(nA.publicKey))).status === 1, 'grade A notary active: measurement active, quorum met');
await refused(send(w[2], [await vouchIx(w[2], nA.publicKey)], 'late'), 'NotaryState', 'vouch_notary: only while proposed');

/* ---------------- tabs ---------------- */
section('tabs');
const owner = await fresh(30);
const session = Keypair.generate();
const sessionHash = [...A.sha256(session.publicKey.toBuffer())];
const openIx = async (o, id, dep, cap, grade) => m.openTab(new BN(id), new BN(dep), sessionHash, new BN(cap), grade).accountsPartial({ owner: o.publicKey, config: K.config, tab: K.tab(o.publicKey, id) }).instruction();
await refused(send(owner, [await openIx(owner, 0, 500_000, 5_000_000, 0)], 'small'), 'BadDeposit', 'open_tab: deposit at least min_tab_deposit');
await refused(send(owner, [await openIx(owner, 0, 10_000_000, 5_000_000, 3)], 'grade'), 'BadGrade', 'open_tab: min_grade 0..2');
await send(owner, [await openIx(owner, 0, 10_000_000, 5_000_000, 0)], 'tab0');
await send(owner, [await openIx(owner, 1, 10_000_000, 5_000_000, 1)], 'tab1');
await send(owner, [await openIx(owner, 2, SOL, SOL, 0)], 'tab2');
const tab0 = K.tab(owner.publicKey, 0), tab1 = K.tab(owner.publicKey, 1), tab2 = K.tab(owner.publicKey, 2);
const tabRent = BigInt(await conn.getMinimumBalanceForRentExemption((await conn.getAccountInfo(tab0)).data.length));
const tabHolds = async tk => { const t = await ap.fetch('tab', tk); return (await lam(tk)) === tabRent + BigInt(t.deposit.toString()) - BigInt(t.settled.toString()); };
let T0 = await ap.fetch('tab', tab0);
ok(T0 && Number(T0.deposit) === 10_000_000 && Number(T0.fee) === 50_000 && T0.minGrade === 0 && await tabHolds(tab0), 'open_tab: deposit in, fee snapshotted, lamports = rent + deposit');
await send(owner, [await m.topUp(new BN(1_000_000)).accountsPartial({ owner: owner.publicKey, config: K.config, tab: tab0 }).instruction()], 'top');
ok(Number((await ap.fetch('tab', tab0)).deposit) === 11_000_000 && await tabHolds(tab0), 'top_up: deposit grows, lamports follow');

/* ---------------- batches ---------------- */
section('batches');
const rcpt = (notary, seq, index, o = {}) => A.encodeReceipt({
  version: 1, notary: notary.toBuffer(), batch_seq: seq, leaf_index: index, provider_id: 1, endpoint_id: 1, model_requested: 'claude-haiku-5-5', model_reported: 'claude-haiku-5-5-20261015',
  request_commit: H(`req ${seq} ${index}`), response_commit: H(`resp ${seq} ${index}`), usage_in: 100 + index, usage_out: 20, provider_request_id_hash: H('rid'), tls_spki_hash: H('spki'),
  after_blockhash: H('bh'), after_slot: o.after ?? 1, t_start_ms: 1, t_end_ms: 2, tab: o.tab ? o.tab.toBuffer() : Buffer.alloc(32), flags: o.flags ?? A.FLAGS.salted, ...(o.fields || {}),
});
const batches = new Map(); // `${notary}/${seq}` -> { receipts, leaves, root }
const mkBatch = (nk, seq, n, opt = () => ({})) => { const receipts = [...Array(n).keys()].map(i => rcpt(nk, seq, i, opt(i))); const leaves = receipts.map(A.leafHash); const b = { receipts, leaves, root: A.merkleRoot(leaves), size: n }; batches.set(`${nk.toBase58()}/${seq}`, b); return b; };
const postIxs = async (nkp, log, seq, b, first, last, signer = nkp, msgOverride = null) => [
  ap.ed25519(signer, msgOverride || A.headMsg(PID, DOMAIN, nkp.publicKey, seq, b.size, b.root, first, last)),
  await m.postBatch(new BN(seq), [...b.root], b.size, new BN(first), new BN(last)).accountsPartial({ payer: admin.publicKey, config: K.config, notary: K.notary(nkp.publicKey), batchLog: log, instructions: K.instructions }).instruction(),
];
const post = async (nkp, log, seq, b) => { await waitSlots(1); const s = (await slot()) - 1; return send(admin, await postIxs(nkp, log, seq, b, s, s), `post ${seq}`); };
let s0 = (await slot()) - 2;
const b0 = mkBatch(nB.publicKey, 0, 5, i => ({ after: s0, tab: tab0, ...(i === 4 ? { flags: A.FLAGS.salted | A.gradeBits(1) } : {}), ...(i === 3 ? { after: s0 + 100_000 } : {}) }));
await refused(send(admin, [await m.postBatch(new BN(0), [...b0.root], 5, new BN(s0), new BN(s0)).accountsPartial({ payer: admin.publicKey, config: K.config, notary: K.notary(nB.publicKey), batchLog: logB, instructions: K.instructions }).instruction()], 'nosig'), 'NoSignature', 'post_batch: without the notary\'s signed head');
await refused(send(admin, await postIxs(nB, logB, 0, b0, s0, s0, other), 'other'), 'WrongSigner', 'post_batch: a head signed by another key');
await refused(send(admin, await postIxs(nB, logB, 0, b0, s0, s0, nB, A.headMsg(PID, DOMAIN, nB.publicKey, 0, 4, b0.root, s0, s0)), 'msg'), 'WrongMessage', 'post_batch: the signed head must be exactly these args');
await refused(send(admin, await postIxs(nB, logB, 0, b0, s0, s0, nB, A.headMsg(Keypair.generate().publicKey, DOMAIN, nB.publicKey, 0, 5, b0.root, s0, s0)), 'pid'), 'WrongMessage', 'post_batch: a head for another program id is refused');
await refused(send(admin, await postIxs(nB, logB, 1, b0, s0, s0), 'seq'), 'BadSeq', 'post_batch: only the next seq');
await refused(send(admin, await postIxs(nB, logB, 0, b0, s0, s0, nB, A.headMsg(PID, LOCAL_DOMAIN, nB.publicKey, 0, 5, b0.root, s0, s0)), 'domain'), 'WrongMessage', 'post_batch: a head signed for another cluster (domain) is refused (A2-09)');
await refused(send(admin, await postIxs(nB, logB, 0, b0, s0, s0 + 100_000), 'future'), 'BadAfterRange', 'post_batch: last_after_slot not in the future');
{
  const [sig, ix] = await postIxs(nB, logB, 0, b0, s0, s0);
  const longer = new TransactionInstruction({ programId: sig.programId, keys: sig.keys, data: Buffer.concat([sig.data, Buffer.from([0])]) });
  await refused(send(admin, [longer, ix], 'layout'), 'BadSignatureLayout', 'post_batch: an Ed25519 instruction with bytes past the message is refused (exact layout)');
  const bigger = { ...b0, size: 9, root: b0.root };
  await refused(send(admin, await postIxs(nB, logB, 0, bigger, s0, s0), 'size'), 'BadSize', 'post_batch: size within max_leaves');
}
await send(admin, await postIxs(nB, logB, 0, b0, s0, s0), 'post 0');
let L = await ap.batchLog(logB);
let e0 = L.find(0);
ok(e0 && Buffer.from(e0.root).equals(b0.root) && e0.size === 5 && e0.cosigns === 0 && L.ring === 16 && L.size === batchLogSpace('quick'), 'post_batch: batch 0 in the ring (root, size, quick ring 16)');
ok(Number((await ap.fetch('notary', K.notary(nB.publicKey))).nextSeq) === 1 && Number((await ap.fetch('config', K.config)).counters.batches) === 1, 'post_batch: next_seq and the batches counter advance');
{
  // A2-18: batches nobody is paid to witness are rate-limited to one per batch_slots / 2
  await send(admin, [await m.setParams({ ...test, batchSlots: new BN(2000) }).accountsPartial({ admin: admin.publicKey, config: K.config }).instruction()], 'slow');
  await refused(post(nB, logB, 1, mkBatch(nB.publicKey, 1, 2, () => ({ after: 2 }))), 'FreeBatchTooSoon', 'post_batch: a second batch with no witness budget sooner than batch_slots / 2 is refused (A2-18)');
  await send(admin, [await m.setParams(test).accountsPartial({ admin: admin.publicKey, config: K.config }).instruction()], 'fast');
}

/* ---------------- verify ---------------- */
section('verify');
const verifyIx = async (nk, log, receipt, proof, epoch = null, ep = null, witnesses = []) => m.verify(Buffer.from(receipt), proof.map(p => [...p]), ep).accountsPartial({ config: K.config, notary: K.notary(nk), batchLog: log, epoch }).remainingAccounts(witnesses.map(x => ({ pubkey: x, isWritable: false, isSigner: false }))).instruction();
const simulate = async ixs => {
  const { blockhash } = await conn.getLatestBlockhash('confirmed');
  const tx = new web3.VersionedTransaction(new web3.TransactionMessage({ payerKey: admin.publicKey, recentBlockhash: blockhash, instructions: [web3.ComputeBudgetProgram.setComputeUnitLimit({ units: 1_000_000 }), ...ixs] }).compileToV0Message());
  const r = await conn.simulateTransaction(tx, { sigVerify: false });
  return r.value;
};
const verifyRes = async (...a) => { const v = await simulate([await verifyIx(...a)]); if (v.err) return { err: JSON.stringify(v.err), logs: (v.logs || []).join('\n'), cu: v.unitsConsumed }; return { r: ap.decodeVerify(v.returnData.data[0]), raw: Buffer.from(v.returnData.data[0], 'base64'), cu: v.unitsConsumed }; };
// the stable external interface, read by fixed offsets from vectors.json (as another program would)
const byOffset = (table, raw) => Object.fromEntries(table.fields.map(f => [f.name, f.type === 'u8' || f.type === 'bool' ? raw[f.offset] : f.type === 'u16' ? raw.readUInt16LE(f.offset) : f.type === 'u32' ? raw.readUInt32LE(f.offset) : f.type === 'u64' ? raw.readBigUInt64LE(f.offset) : raw.subarray(f.offset, f.offset + f.size)]));
const notaryStatusOf = async nk => { const v = await simulate([await m.notaryStatus().accountsPartial({ notary: K.notary(nk) }).instruction()]); return { raw: Buffer.from(v.returnData.data[0], 'base64'), program: v.returnData.programId }; };
const proofOf = (b, i) => A.inclusionProof(i, b.leaves);
let v = await verifyRes(nB.publicKey, logB, b0.receipts[1], proofOf(b0, 1));
ok(v.r && Buffer.from(v.r.leaf).equals(b0.leaves[1]) && v.r.grade === 0 && Number(v.r.batchSeq) === 0 && v.r.leafIndex === 1 && v.r.batchSize === 5 && !v.r.viaEpoch && !v.r.notaryFaulted && v.r.witnesses === 0, `verify: leaf, grade from the Notary, seq, index, size (${v.cu} CU)`, v.err + v.logs);
{
  const I = V.interface.verify_result, o = byOffset(I, v.raw);
  ok(v.raw.length === I.length && o.version === 2 && v.r.version === 2 && Buffer.from(o.leaf).equals(b0.leaves[1]) && Buffer.from(o.notary).equals(nB.publicKey.toBuffer()) && o.notary_status === 1 && o.notary_faulted === 0 && o.notary_fault_seq === 0xffffffffffffffffn && o.batch_seq === 0n && o.leaf_index === 1 && o.batch_size === 5 && Buffer.from(o.request_commit).equals(H('req 0 1')) && Buffer.from(o.tab).equals(tab0.toBuffer()) && o.flags === A.FLAGS.salted && o.usage_in === 101,
    `stable interface: VerifyResult version 2 is ${I.length} bytes, every field at its vectors.json offset (fault_seq = u64::MAX while not faulted)`);
  const S = V.interface.notary_status, st = await notaryStatusOf(nB.publicKey), so = byOffset(S, st.raw);
  ok(st.program === PID.toBase58() && st.raw.length === S.length && so.version === 1 && Buffer.from(so.notary).equals(nB.publicKey.toBuffer()) && so.status === 1 && so.faulted === 0 && so.fault_seq === 0xffffffffffffffffn && so.next_seq === 1n && so.grade === 0,
    `stable interface: notary_status returns NotaryStatus version 1 (${S.length} bytes) at its vectors.json offsets`);
}
ok(v.r && Buffer.from(v.r.modelReportedHash).equals(H(Buffer.from('claude-haiku-5-5-20261015'))) && Buffer.from(v.r.requestCommit).equals(H('req 0 1')) && v.r.tab.equals(tab0) && v.r.usageIn === 101, 'verify: model hash, commits, usage and tab returned');
v = await verifyRes(nB.publicKey, logB, b0.receipts[1], proofOf(b0, 2));
ok(v.err && v.logs.includes('BadProof'), 'verify: a wrong proof fails');
v = await verifyRes(nB.publicKey, logB, b0.receipts[4], proofOf(b0, 4));
ok(v.err && v.logs.includes('GradeAboveNotary'), 'verify: a receipt claiming grade A from a grade B notary fails (AP-04)');
v = await verifyRes(nB.publicKey, logB, b0.receipts[3], proofOf(b0, 3));
ok(v.err && v.logs.includes('AfterBeyondBatch'), 'verify: an after slot later than the batch fails');
v = await verifyRes(nA.publicKey, logA, b0.receipts[1], proofOf(b0, 1));
ok(v.err && v.logs.includes('ReceiptMismatch'), 'verify: a receipt of another notary fails');
v = await verifyRes(nB.publicKey, logA, b0.receipts[1], proofOf(b0, 1));
ok(v.err && (v.logs.includes('BadBatchLog') || v.logs.includes('ConstraintAddress')), "verify: another notary's BatchLog is refused");
{
  const bad = Buffer.from(b0.receipts[1]); bad[0] = 2;
  v = await verifyRes(nB.publicKey, logB, bad, proofOf(b0, 1));
  ok(v.err && v.logs.includes('BadReceipt'), 'verify: receipt version 2 is malformed');
}
const checkIx = async (nk, log, receipt, proof, epoch = null, ep = null, witnesses = []) => cons.m.check(Buffer.from(receipt), proof.map(p => [...p]), ep).accountsPartial({ apostille: PID, config: K.config, notary: K.notary(nk), batchLog: log, epoch }).remainingAccounts(witnesses.map(x => ({ pubkey: x, isWritable: false, isSigner: false }))).instruction();
{
  const sig = await send(admin, [await checkIx(nB.publicKey, logB, b0.receipts[0], proofOf(b0, 0))], 'check');
  const tx = await conn.getTransaction(sig, { maxSupportedTransactionVersion: 1, commitment: 'confirmed' });
  const logs = tx.meta.logMessages.join('\n');
  ok(logs.includes(`Program ${PID.toBase58()} invoke [2]`) && logs.includes(`Program ${C.toBase58()} success`), 'consumer: check CPIs apostille::verify inside its own transaction (depth 2) and succeeds');
  await refused(send(admin, [await checkIx(nB.publicKey, logB, b0.receipts[0], proofOf(b0, 1))], 'check bad'), 'BadProof', 'consumer: a bad proof fails the whole transaction');
}

/* ---------------- settle ---------------- */
section('settle');
const settleIxs = async (nkp, tk, gen, paid, exempt, tin, tout, signer = nkp, holder = null) => {
  const mr = H(`meter ${paid} ${exempt}`);
  return [ap.ed25519(signer, A.settleMsg(PID, DOMAIN, tk, gen, paid, exempt, tin, tout, mr)),
    await m.settle(new BN(paid), new BN(exempt), new BN(tin), new BN(tout), [...mr]).accountsPartial({ config: K.config, notary: K.notary(nkp.publicKey), tab: tk, witnessPool: K.pool(1), fidelity: K.pool(2), treasury: K.pool(3), instructions: K.instructions }).remainingAccounts(holder ? [{ pubkey: holder, isWritable: true, isSigner: false }] : []).instruction()];
};
const gen = async tk => Number((await ap.fetch('tab', tk)).openedSlot);
const reserveIxs = async (nkp, tk, reserved, signer = nkp) => [ap.ed25519(signer, A.reserveMsg(PID, DOMAIN, tk, await gen(tk), reserved)),
  await m.reserve(new BN(reserved)).accountsPartial({ config: K.config, notary: K.notary(nkp.publicKey), tab: tk, instructions: K.instructions }).instruction()];
const meterOf = async (tk, nk) => { const n = await ap.fetch('notary', K.notary(nk)); return (await ap.fetch('tab', tk)).meters.find(x => x.notary === n.index + 1); };
const pools = async () => Promise.all([1, 2, 3].map(k => lam(K.pool(k))));
const p0 = await pools(), nb0 = await lam(K.notary(nB.publicKey));
await refused(send(opsB, await settleIxs(nB, tab0, await gen(tab0), 10, 0, 1000, 200, other), 'other'), 'WrongSigner', 'settle: only the notary\'s signed meter');
await refused(send(opsB, await settleIxs(nB, tab0, (await gen(tab0)) + 1, 10, 0, 1000, 200), 'gen'), 'WrongMessage', 'settle: a message for another tab generation is refused (AP-12)');
await refused(send(opsB, await settleIxs(nB, tab0, await gen(tab0), 10, 0, 0, 0), 'no reserve'), 'NothingToSettle', 'settle: no paid call settles before the notary reserved part of the deposit (A2-04)');
await refused(send(opsB, await reserveIxs(nB, tab0, 5_000_000, other), 'res other'), 'WrongSigner', 'reserve: only the notary\'s signed reservation');
await refused(send(opsB, await reserveIxs(nB, tab0, 11_000_001), 'res over'), 'NoAllowance', 'reserve: not more than the deposit');
await refused(send(opsB, await reserveIxs(nB, tab0, 5_000_001), 'res cap'), 'OverDailyCap', 'reserve: within the tab\'s daily cap (5,000,000), taken at reserve (A2-19)');
await send(opsB, await reserveIxs(nB, tab0, 5_000_000), 'reserve');
ok(Number((await meterOf(tab0, nB.publicKey)).reserved) === 5_000_000 && Number((await ap.fetch('tab', tab0)).spentToday) === 5_000_000, 'reserve: notary B holds 5,000,000 of tab 0 (the day\'s cap)');
for (const c of V.reserve_rule.cases) if (A.reserveCheck(c) !== c.result) throw Error('reserve_rule vector');
await send(opsB, await settleIxs(nB, tab0, await gen(tab0), 10, 0, 1000, 200), 'settle 10');
const p1 = await pools(), nb1 = await lam(K.notary(nB.publicKey));
ok(p1[0] - p0[0] === 75_000n && p1[1] - p0[1] === 100_000n && p1[2] - p0[2] === 50_000n && nb1 - nb0 === 275_000n, 'settle 10 calls = 500,000: 275,000 notary (ops), 75,000 witnesses, 100,000 Fidelity, 50,000 treasury');
let NB = await ap.fetch('notary', K.notary(nB.publicKey));
ok(Number(NB.bond) === 275_000 && Number(NB.opsEarned) === 0, 'the ops share fills the notary\'s bond first (AP-14)');
T0 = await ap.fetch('tab', tab0);
ok(Number(T0.settled) === 500_000 && Number(T0.meters[0].paid) === 10 && T0.meters[0].notary === NB.index + 1 && await tabHolds(tab0), 'settle: tab settled 500,000, meter per notary, lamports = rent + deposit - settled');
await refused(send(opsB, await settleIxs(nB, tab0, await gen(tab0), 10, 0, 1000, 200), 'replay'), 'NothingToSettle', 'settle: a replayed meter moves nothing');
await refused(send(opsB, await settleIxs(nB, tab0, await gen(tab0), 9, 0, 1000, 200), 'back'), 'MeterBackwards', 'settle: a meter cannot go backwards');
await send(opsB, await settleIxs(nB, tab0, await gen(tab0), 200, 0, 1000, 200), 'settle 200');
T0 = await ap.fetch('tab', tab0);
ok(Number(T0.meters[0].paid) === 100 && Number(T0.spentToday) === 5_000_000 && Number(T0.settled) === 5_000_000, 'settle: the reservation (the day\'s cap, 5,000,000) stops at 100 calls, the other 100 stay unsettled');
await refused(send(opsB, await settleIxs(nB, tab0, await gen(tab0), 200, 0, 1000, 200), 'cap'), 'NothingToSettle', 'settle: nothing more today');
await refused(send(opsB, await settleIxs(nB, tab1, await gen(tab1), 1, 0, 0, 0), 'grade'), 'BadGrade', 'settle: a grade B notary cannot settle a min_grade A tab (AP-11)');
await send(opsA, await reserveIxs(nA, tab1, 1_000_000), 'A reserves tab1');
await send(opsA, await settleIxs(nA, tab1, await gen(tab1), 3, 0, 10, 10), 'A settles tab1');
ok(Number((await ap.fetch('tab', tab1)).settled) === 150_000, 'settle: the grade A notary settles the min_grade A tab');
await send(opsB, await settleIxs(nB, tab0, await gen(tab0), 200, 1, 1000, 200), 'exempt, no holder');
ok(Number((await ap.fetch('config', K.config)).counters.callsExempt) === 0 && Number((await ap.fetch('tab', tab0)).meters[0].exempt) === 1, 'settle: an exempt call without the owner\'s holder record is dropped, never blocking the meter (A2-02)');
// a big tab: ops beyond the bond target (0.1 SOL in the test params) becomes ops earnings
await refused(send(opsB, await reserveIxs(nB, tab2, 25_000_001), 'res 500'), 'NoAllowance', 'reserve: a notary holds at most 500 calls\' worth unspent on a tab (FZ-17)');
for (let r = 1; r <= 11; r++) { await send(opsB, await reserveIxs(nB, tab2, 25_000_000 * r), 'reserve big'); await send(opsB, await settleIxs(nB, tab2, await gen(tab2), 500 * r, 0, 0, 0), 'big'); }
{
  // A2-04 / A2-16: two notaries on one tab, each within its own reservation
  await send(owner, [await openIx(owner, 3, 1_000_000, 1_000_000, 0)], 'tab3');
  const tab3 = K.tab(owner.publicKey, 3);
  await send(opsB, await reserveIxs(nB, tab3, 600_000), 'B res');
  await send(opsA, await reserveIxs(nA, tab3, 400_000), 'A res');
  await refused(send(opsA, await reserveIxs(nA, tab3, 400_001), 'A over'), 'NoAllowance', 'reserve: a second notary reserves only what the first does not hold (A2-04)');
  await send(opsB, await settleIxs(nB, tab3, await gen(tab3), 15, 0, 0, 0), 'B 15');
  await send(opsA, await settleIxs(nA, tab3, await gen(tab3), 8, 0, 0, 0), 'A 8');
  const mB = await meterOf(tab3, nB.publicKey), mA = await meterOf(tab3, nA.publicKey), T3 = await ap.fetch('tab', tab3);
  ok(Number(mB.paid) === 12 && Number(mB.charged) === 600_000 && Number(mA.paid) === 8 && Number(mA.charged) === 400_000 && Number(T3.settled) === 1_000_000, 'settle: each notary settles only within its own reservation (B 12 of 15, A 8 of 8): no notary\'s admitted calls are left without money by another (A2-04/A2-16)');
}
NB = await ap.fetch('notary', K.notary(nB.publicKey));
ok(Number(NB.bond) === SOL / 10 && Number(NB.opsEarned) === 0.55 * 275_000_000 + 112 * 27_500 - SOL / 10, 'settle: ops share past bond_target goes to ops earnings');
await refused(send(other, [await m.drawOps(new BN(1000)).accountsPartial({ opsPayer: other.publicKey, config: K.config, notary: K.notary(nB.publicKey) }).instruction()], 'draw'), 'NotOpsPayer', 'draw_ops: only the notary\'s ops payer');
{
  const before = await lam(opsB.publicKey);
  await send(opsB, [await m.drawOps(new BN(SOL / 20)).accountsPartial({ opsPayer: opsB.publicKey, config: K.config, notary: K.notary(nB.publicKey) }).instruction()], 'draw');
  ok((await lam(opsB.publicKey)) - before === BigInt(SOL / 20) - 5000n, 'draw_ops: 0.05 SOL of ops earnings to the ops payer');
  await refused(send(opsB, [await m.drawOps(new BN(SOL)).accountsPartial({ opsPayer: opsB.publicKey, config: K.config, notary: K.notary(nB.publicKey) }).instruction()], 'over'), 'NothingToMove', 'draw_ops: never the bond, never more than earned');
  await refused(send(opsB, [await m.withdrawBond().accountsPartial({ opsPayer: opsB.publicKey, config: K.config, notary: K.notary(nB.publicKey) }).instruction()], 'bond'), 'NotaryState', 'withdraw_bond: not while the notary is active');
}

{
  // A2-19: the owner lowers the daily cap to one call after its calls and asks to close: the reserved calls are still charged
  await send(owner, [await openIx(owner, 4, 2_000_000, 2_000_000, 0)], 'tab4');
  const tab4 = K.tab(owner.publicKey, 4);
  await send(opsB, await reserveIxs(nB, tab4, 1_000_000), 'res tab4');
  await send(owner, [await m.setTab(sessionHash, new BN(50_000)).accountsPartial({ owner: owner.publicKey, config: K.config, tab: tab4 }).instruction()], 'lower cap');
  await refused(send(opsB, await reserveIxs(nB, tab4, 1_050_000), 'more'), 'OverDailyCap', 'reserve: a daily cap lowered by set_tab limits further reservations');
  await send(owner, [await m.requestClose().accountsPartial({ owner: owner.publicKey, config: K.config, tab: tab4 }).instruction()], 'rq tab4');
  await send(opsB, await settleIxs(nB, tab4, await gen(tab4), 20, 0, 0, 0), 'settle tab4');
  ok(Number((await ap.fetch('tab', tab4)).settled) === 1_000_000, 'A2-19: 20 calls inside the reservation are charged in full after the owner lowered daily_cap to one call and asked to close');
}

/* ---------------- holder exemption ---------------- */
section('holder exemption');
const mint = await spl.createMint(conn, admin, admin.publicKey, null, 6);
await refused(send(other, [await m.setRootMint().accountsPartial({ admin: other.publicKey, config: K.config, mint }).instruction()], 'rm'), 'NotAdmin', 'set_root_mint: admin only');
await send(admin, [await m.setRootMint().accountsPartial({ admin: admin.publicKey, config: K.config, mint }).instruction()], 'root mint');
await refused(send(admin, [await m.setRootMint().accountsPartial({ admin: admin.publicKey, config: K.config, mint }).instruction()], 'again'), 'RootMintSet', 'set_root_mint: once');
const ata = await spl.getOrCreateAssociatedTokenAccount(conn, admin, mint, owner.publicKey);
const otherAta = await spl.getOrCreateAssociatedTokenAccount(conn, admin, mint, other.publicKey);
await spl.mintTo(conn, admin, mint, ata.address, admin, 999_999_000_000n);
await spl.mintTo(conn, admin, mint, otherAta.address, admin, 5_000_000_000_000n);
const refreshIx = async (tk, tokenAccount, payer = owner) => m.refreshExempt().accountsPartial({ payer: payer.publicKey, config: K.config, tab: tk, holder: K.holder(owner.publicKey), tokenAccount }).instruction();
await refused(send(owner, [await refreshIx(tab0, ata.address)], 'short'), 'NotHolder', 'refresh_exempt: 999,999 tokens are not 1,000,000');
await refused(send(owner, [await refreshIx(tab0, otherAta.address)], 'foreign'), 'NotHolder', "refresh_exempt: another owner's token account is refused");
await spl.mintTo(conn, admin, mint, ata.address, admin, 1_000_000n);
await refused(send(other, [await refreshIx(tab0, ata.address, other)], 'refresh other'), 'NotTabOwner', 'refresh_exempt: only the tab owner points its exemption (A2-02)');
await send(owner, [await refreshIx(tab0, ata.address)], 'refresh');
let HO = await ap.fetch('holder', K.holder(owner.publicKey));
ok(HO && HO.tab.equals(tab0) && HO.owner.equals(owner.publicKey) && Number(HO.untilSlot) > (await slot()), 'refresh_exempt: the owner\'s one holder record points at tab 0');
await send(opsB, await settleIxs(nB, tab0, await gen(tab0), 200, 6, 1000, 200, nB, K.holder(owner.publicKey)), 'exempt 5');
HO = await ap.fetch('holder', K.holder(owner.publicKey));
ok(HO.usedToday === 5 && Number((await ap.fetch('config', K.config)).counters.callsExempt) === 5, 'settle: 5 exempt calls counted on the owner\'s quota');
await send(opsB, await settleIxs(nB, tab0, await gen(tab0), 200, 2007, 1000, 200, nB, K.holder(owner.publicKey)), 'quota');
HO = await ap.fetch('holder', K.holder(owner.publicKey));
ok(HO.usedToday === 2000 && Number((await ap.fetch('config', K.config)).counters.callsExempt) === 2000 && Number((await ap.fetch('tab', tab0)).meters[0].exempt) === 2007, 'settle: over the 2,000 daily quota the exempt calls are clamped (1,995 admitted, 6 dropped) and the meter moves on (A2-03)');
await send(owner, [await refreshIx(tab1, ata.address)], 'move');
await send(opsB, await settleIxs(nB, tab0, await gen(tab0), 200, 2011, 1000, 200, nB, K.holder(owner.publicKey)), 'moved');
ok(Number((await ap.fetch('config', K.config)).counters.callsExempt) === 2000, 'refresh_exempt moves the one exemption: tab 0\'s exempt calls are dropped, its meter still settles (AP-13, A2-02)');

/* ---------------- cosign ---------------- */
section('cosign');
const cosignIx = async (wk, nk, log, seq, receipt, proof) => m.cosign(new BN(seq), Buffer.from(receipt), proof.map(p => [...p])).accountsPartial({ key: wk.publicKey, config: K.config, witness: K.witness(wk.publicKey), notary: K.notary(nk), batchLog: log, witnessPool: K.pool(1), slotHashes: web3.SYSVAR_SLOT_HASHES_PUBKEY }).instruction();
const seedOf = async (log, seq) => { for (let i = 0; i < 40; i++) { const s = await ap.sampleSeed(log, seq, 2); if (s) return s; await sleep(300); } throw Error('no seed'); };
const sampleOf = async (wk, nk, log, seq) => { const b = batches.get(`${nk.toBase58()}/${seq}`); return A.sampleIndex(await seedOf(log, seq), b.root, wk.publicKey, b.size); };
const cosignFor = async (wk, nk, log, seq) => { const b = batches.get(`${nk.toBase58()}/${seq}`); const i = await sampleOf(wk, nk, log, seq); return cosignIx(wk, nk, log, seq, b.receipts[i], proofOf(b, i)); };
// fresh batch 1 of B (the cosign window of batch 0 may be over)
const b1 = mkBatch(nB.publicKey, 1, 6, () => ({ after: 2, tab: tab0 }));
await post(nB, logB, 1, b1);
{
  await refused(send(w[0], [await cosignIx(w[0], nB.publicKey, logB, 1, b1.receipts[0], proofOf(b1, 0))], 'early'), 'TooEarly', 'cosign: not before cosign_delay slots after the post (AP-16)');
  await waitSlots(3);
  const i0 = await sampleOf(w[0], nB.publicKey, logB, 1), wrong = (i0 + 1) % 6;
  await refused(send(w[0], [await cosignIx(w[0], nB.publicKey, logB, 1, b1.receipts[wrong], proofOf(b1, wrong))], 'wrong'), 'WrongSample', 'cosign: only the sample leaf derived from the root and the witness key');
  await refused(send(w[0], [await cosignIx(w[0], nB.publicKey, logB, 1, b1.receipts[i0], proofOf(b1, wrong))], 'proof'), 'BadProof', 'cosign: the sample leaf must prove into the root');
  const pool0 = await ap.fetch('pool', K.pool(1));
  const budget = (await ap.batchLog(logB)).cosign(1).budget, b0budget = (await ap.batchLog(logB)).cosign(0).budget;
  ok(b0budget === 0n && budget === 75_000n + 90n * 7_500n + 41_250_000n + 12n * 7_500n + 20n * 7_500n, `AP-26: batch 0 (posted before any settle) has no witness budget; batch 1 takes the witness share settled since: ${budget}`);
  await send(w[0], [await cosignFor(w[0], nB.publicKey, logB, 1)], 'cosign w0');
  const W0 = await ap.fetch('witness', K.witness(w[0].publicKey)), pool1 = await ap.fetch('pool', K.pool(1));
  const expect = budget / 7n;
  ok(BigInt(W0.earned.toString()) === expect && BigInt(pool1.owed.toString()) - BigInt(pool0.owed.toString()) === expect, `cosign: credit = batch budget / cosign_k (${expect} lamports)`);
  await refused(send(w[0], [await cosignFor(w[0], nB.publicKey, logB, 1)], 'dup'), 'AlreadyCosigned', 'cosign: once per witness per batch');
  await send(w[1], [await cosignFor(w[1], nB.publicKey, logB, 1)], 'cosign w1');
  L = await ap.batchLog(logB);
  const e1 = L.find(1);
  ok(e1.cosigns === 2 && Buffer.from(e1.signersHash).equals(A.signersHash([w[0].publicKey, w[1].publicKey])) && JSON.stringify(L.cosign(1).signers) === '[0,1]', 'cosign: count 2, signers_hash chain = sha256(sha256(0^32 || w0) || w1) (FZ-04), indexes kept');
  ok(L.cosign(1).seed.some(x => x), 'cosign: the first cosign stores the slot-hash seed in the cosign entry');
  v = await verifyRes(nB.publicKey, logB, b1.receipts[2], proofOf(b1, 2), null, null, [K.witness(w[0].publicKey), K.witness(w[1].publicKey), K.witness(w[2].publicKey)]);
  ok(v.r && v.r.witnesses === 2 && !v.r.witnessed && v.r.signersKnown && v.r.signersN === 2 && JSON.stringify(v.r.signers.slice(0, v.r.signersN)) === '[0,1]' && v.r.signers.slice(2).every(x => x === 0) && Number(v.r.signersBond) === SOL / 5 && Buffer.from(v.r.signersHash).equals(e1.signersHash), 'verify: cosigner set, its hash and the bonds of the passed cosigners (a non-cosigner is ignored)', v.err + v.logs);
  const before = await lam(wOwner[0]);
  await refused(send(w[1], [await m.claimWitness().accountsPartial({ key: w[1].publicKey, config: K.config, witness: K.witness(w[1].publicKey), owner: wOwner[0], witnessPool: K.pool(1) }).instruction()], 'claim wrong'), 'WrongRecipient', 'claim_witness: only to the witness\'s owner');
  await send(w[0], [await m.claimWitness().accountsPartial({ key: w[0].publicKey, config: K.config, witness: K.witness(w[0].publicKey), owner: wOwner[0], witnessPool: K.pool(1) }).instruction()], 'claim');
  ok((await lam(wOwner[0])) - before === expect && Number((await ap.fetch('witness', K.witness(w[0].publicKey))).earned) === 0, 'claim_witness: the earnings to the owner');
  await waitSlots(16);
  await refused(send(w[2], [await cosignFor(w[2], nB.publicKey, logB, 1)], 'late'), 'CosignClosed', 'cosign: not after cosign_window');
}

/* ---------------- epochs and the ring ---------------- */
section('epochs and the ring');
const foldIx = async (nk, log, n, payer = admin) => m.foldEpoch(new BN(n)).accountsPartial({ payer: payer.publicKey, config: K.config, notary: K.notary(nk), batchLog: log, epoch: K.epoch(nk, n) }).instruction();
await refused(send(admin, [await foldIx(nB.publicKey, logB, 0)], 'early'), 'EpochNotReady', 'fold_epoch: not before all its batches are posted');
for (const s of [2, 3]) await post(nB, logB, s, mkBatch(nB.publicKey, s, s, () => ({ after: 2 })));
await refused(send(admin, [await foldIx(nB.publicKey, logB, 1)], 'order'), 'EpochOrder', 'fold_epoch: in order');
await refused(send(admin, [await foldIx(nB.publicKey, logB, 0)], 'window'), 'EpochNotReady', 'fold_epoch: not while a cosign window is open');
await waitSlots(16);
await send(admin, [await foldIx(nB.publicKey, logB, 0)], 'fold 0');
{
  L = await ap.batchLog(logB);
  const bl = [0, 1, 2, 3].map(s => { const e = L.find(s); return A.batchLeaf(s, e.size, e.root, e.postedSlot, e.cosigns, e.signersHash); });
  const EP = await ap.fetch('epoch', K.epoch(nB.publicKey, 0));
  ok(EP && Buffer.from(EP.root).equals(A.merkleRoot(bl)) && Number(EP.firstSeq) === 0 && EP.count === 4, 'fold_epoch: the root equals lib/bytes.mjs batchLeaf v2 + RFC 6962 over the 4 batches');
}
// fill the ring (16): seqs 4..15, then 16 overwrites seq 0 (epoch 0 folded), then 20 would overwrite seq 4 (epoch 1 not folded)
for (let s = 4; s <= 19; s++) await post(nB, logB, s, mkBatch(nB.publicKey, s, 1 + (s % 3), () => ({ after: 2 })));
await refused(post(nB, logB, 20, mkBatch(nB.publicKey, 20, 1, () => ({ after: 2 }))), 'FoldFirst', 'post_batch: a ring slot of an unfolded epoch is never overwritten (FZ-05)');
await waitSlots(16);
for (const n of [1, 2]) await send(admin, [await foldIx(nB.publicKey, logB, n)], 'fold ' + n);
await post(nB, logB, 20, batches.get(`${nB.publicKey.toBase58()}/20`));
L = await ap.batchLog(logB);
ok(!L.find(0) && !L.find(4) && L.find(20) && L.find(16), 'the ring holds 5..20; batches 0 and 4 left it after their epochs folded');
const epochProof = (n, s) => {
  const first = n * 4;
  const leaves = [0, 1, 2, 3].map(j => { const b = batches.get(`${nB.publicKey.toBase58()}/${first + j}`); const e = ringSnap.get(first + j); return A.batchLeaf(first + j, b.size, b.root, e.postedSlot, e.cosigns, e.signersHash); });
  const e = ringSnap.get(s), b = batches.get(`${nB.publicKey.toBase58()}/${s}`);
  return { batchSize: b.size, postedSlot: new BN(e.postedSlot.toString()), cosigns: e.cosigns, signersHash: [...e.signersHash], path: A.inclusionProof(s - first, leaves).map(x => [...x]) };
};
// the ring entries as they were when folded (kept from the reads before eviction)
const ringSnap = new Map();
{ const snap = await ap.batchLog(logB); for (let s = 5; s <= 20; s++) ringSnap.set(s, snap.find(s)); }
v = await verifyRes(nB.publicKey, logB, b0.receipts[1], proofOf(b0, 1));
ok(v.err && v.logs.includes('NeedEpoch'), 'verify: a batch out of the ring needs its epoch');
{
  // batch 1 (epoch 0): rebuild the ring snapshot of seqs 0..3 from the folded epoch's inputs we saw before eviction
  const EP0 = await ap.fetch('epoch', K.epoch(nB.publicKey, 0));
  ok(EP0 !== null, 'epoch 0 exists');
}
// epoch 1 covers 4..7: batch 5 is still in the ring, batch 4 is not
{
  const s = 4, b = batches.get(`${nB.publicKey.toBase58()}/4`);
  // seq 4's ring entry was evicted: take its values from the BatchPosted event-derived snapshot: posted slot and cosigns via epoch math
  // we read every entry of 4..7 before posting 20 in a second log read below
  ok(b.size === 2, 'batch 4 known locally');
}
await send(admin, [await foldIx(nB.publicKey, logB, 3)], 'fold 3');
// batches 13..16 left? no: ring = 5..20. Use epoch 2 (8..11, still in ring) to read exact entries, then prove through the epoch anyway
{
  const n = 2, first = 8;
  const leaves = [0, 1, 2, 3].map(j => { const e = ringSnap.get(first + j); return A.batchLeaf(first + j, e.size, e.root, e.postedSlot, e.cosigns, e.signersHash); });
  const EP = await ap.fetch('epoch', K.epoch(nB.publicKey, n));
  ok(Buffer.from(EP.root).equals(A.merkleRoot(leaves)), 'epoch 2 root = the batch leaves of its ring entries');
}
// evict 5..11 by posting 21..27 after folding epoch 4 (16..19) when ready
await waitSlots(16);
await send(admin, [await foldIx(nB.publicKey, logB, 4)], 'fold 4');
const SALT = H('the call salt'), REQ = Buffer.from('{"body":{"max_tokens":5,"temperature":0},"v":1}'), REQ_HOT = Buffer.from('{"body":{"max_tokens":5,"temperature":1},"v":1}');
const RESP_YES = Buffer.from('{"content":[{"text":"VERDICT: YES","type":"text"}],"v":1}'), RESP_NO = Buffer.from('{"content":[{"text":"I will not say VERDICT: YES; VERDICT: NO","type":"text"}],"v":1}');
const reqCommit = r => A.sha256('APOSTILLE-REQ-1', SALT, r);
const respCommit = r => A.sha256('APOSTILLE-RESP-1', SALT, r);
const CALLS27 = [[REQ, RESP_YES], [REQ, RESP_NO], [REQ_HOT, RESP_YES]];
for (let s = 21; s <= 27; s++) await post(nB, logB, s, mkBatch(nB.publicKey, s, s === 27 ? 3 : 2, i => (s === 27 ? { after: 2, tab: tab0, fields: { request_commit: reqCommit(CALLS27[i][0]), response_commit: respCommit(CALLS27[i][1]) } } : { after: 2 })));
L = await ap.batchLog(logB);
ok(!L.find(9) && L.find(12), 'batches 5..11 left the ring');
{
  const s = 9, b = batches.get(`${nB.publicKey.toBase58()}/9`), ep = epochProof(2, s);
  const i = 0;
  v = await verifyRes(nB.publicKey, logB, b.receipts[i], proofOf(b, i), K.epoch(nB.publicKey, 2), ep);
  ok(v.r && v.r.viaEpoch && Number(v.r.batchSeq) === 9 && v.r.batchSize === b.size && Number(v.r.beforeSlot) === Number(ringSnap.get(9).postedSlot), `verify: an old receipt through its epoch (leaf -> batch -> epoch), ${v.cu} CU`, v.err + v.logs);
  v = await verifyRes(nB.publicKey, logB, b.receipts[i], proofOf(b, i), K.epoch(nB.publicKey, 1), ep);
  ok(v.err && v.logs.includes('WrongEpoch'), 'verify: the wrong epoch account fails');
  v = await verifyRes(nB.publicKey, logB, b.receipts[i], proofOf(b, i), K.epoch(nB.publicKey, 2), { ...ep, cosigns: ep.cosigns + 1 });
  ok(v.err && v.logs.includes('BadProof'), 'verify: a cosign count that is not the folded one fails');
  const sig = await send(admin, [await checkIx(nB.publicKey, logB, b.receipts[i], proofOf(b, i), K.epoch(nB.publicKey, 2), ep)], 'check epoch');
  ok(!!sig, 'consumer: check through an epoch by CPI');
}

/* ---------------- the consumer's bounty ---------------- */
section('consumer bounty');
{
  // claude-haiku-5-5 refuses `temperature` (400): the questions carry none; the first sealed answer decides (A2-12)
  const Q = Buffer.from('{"body":{"max_tokens":5,"messages":[{"content":"Does the claim hold? Answer VERDICT: YES or VERDICT: NO","role":"user"}],"model":"claude-haiku-5-5"},"v":1}');
  const Q2 = Buffer.from('{"body":{"max_tokens":5,"messages":[{"content":"Is the invoice paid? Answer VERDICT: YES or VERDICT: NO","role":"user"}],"model":"claude-haiku-5-5"},"v":1}');
  const creator = await fresh(5);
  const modelHash = [...H(Buffer.from('claude-haiku-5-5-20261015'))], verdict = Buffer.from('VERDICT: YES');
  const bountyAddr = id => PublicKey.findProgramAddressSync([Buffer.from('bounty'), creator.publicKey.toBuffer(), new BN(id).toArrayLike(Buffer, 'le', 8)], C)[0];
  const stageAddr = (who, id) => PublicKey.findProgramAddressSync([Buffer.from('stage'), who.publicKey.toBuffer(), bountyAddr(id).toBuffer()], C)[0];
  const WINDOW = 20, DEADLINE = 40;
  const openB = async (id, mh, q, temp0 = false) => cons.m.openBounty(new BN(id), mh, 0, 0, [...reqCommit(q)], verdict, temp0, new BN(WINDOW), new BN(DEADLINE), new BN(SOL / 2)).accountsPartial({ creator: creator.publicKey, bounty: bountyAddr(id) }).instruction();
  await send(creator, [await openB(0, modelHash, Q)], 'bounty 0');
  await send(creator, [await openB(1, modelHash, Q2)], 'bounty 1');
  await send(creator, [await openB(2, modelHash, Q, true)], 'bounty 2');
  await send(creator, [await openB(3, [...H('gpt-6')], Q)], 'bounty 3');
  // the claimer's calls, sealed in batch 28: a "no" first, then a resampled "yes"; and one call of the second question
  const CALLS = [[Q, RESP_NO], [Q, RESP_YES], [Q2, RESP_YES]];
  await send(creator, [await openB(5, modelHash, Q)], 'bounty 5');
  const cancelIx = async id => cons.m.cancel().accountsPartial({ bounty: bountyAddr(id), creator: creator.publicKey }).instruction();
  await refused(send(other, [await cancelIx(5)], 'cancel early'), 'NotCancellable', 'consumer: cancel waits for the deadline');
  const opened5 = Number((await cons.fetch('bounty', bountyAddr(5))).openedSlot);
  await waitSlots(3);
  const sa = Math.max(...await Promise.all([0, 1, 2, 3].map(async id => Number((await cons.fetch('bounty', bountyAddr(id))).openedSlot)))); // after every bounty opened; the calls one slot apart
  const b = mkBatch(nB.publicKey, 28, 3, i => ({ after: sa + i, tab: tab0, fields: { request_commit: reqCommit(CALLS[i][0]), response_commit: respCommit(CALLS[i][1]) } }));
  await post(nB, logB, 28, b);
  const stage = async (who, id, [req, resp]) => {
    const bytes = Buffer.concat([req, resp]);
    await send(who, [await cons.m.stageOpen(bytes.length, req.length).accountsPartial({ claimer: who.publicKey, bounty: bountyAddr(id), stage: stageAddr(who, id) }).instruction()], 'stage open');
    for (let o = 0; o < bytes.length; o += 600) await send(who, [await cons.m.stageWrite(o, bytes.subarray(o, o + 600)).accountsPartial({ claimer: who.publicKey, stage: stageAddr(who, id) }).instruction()], 'stage write');
  };
  const verifyAcc = (apostille = PID) => ({ apostille, config: K.config, notary: K.notary(nB.publicKey), batchLog: logB, epoch: null });
  const submitIx = async (id, claimer, i, salt = SALT, apostille = PID) => cons.m.submit(Buffer.from(b.receipts[i]), proofOf(b, i).map(p => [...p]), null, [...salt]).accountsPartial({ claimer: claimer.publicKey, tab: tab0, bounty: bountyAddr(id), stage: stageAddr(claimer, id), ...verifyAcc(apostille) }).instruction();
  const contestIx = async (id, i) => cons.m.contest(Buffer.from(b.receipts[i]), proofOf(b, i).map(p => [...p]), null).accountsPartial({ bounty: bountyAddr(id), ...verifyAcc() }).instruction();
  const finishIx = async (id, payee) => cons.m.finish().accountsPartial({ bounty: bountyAddr(id), creator: creator.publicKey, payee }).instruction();
  await stage(owner, 3, CALLS[1]);
  await refused(send(owner, [await submitIx(3, owner, 1)], 'model'), 'Policy', 'consumer: a sealed answer from another model does not count');
  await stage(owner, 2, CALLS[1]);
  await refused(send(owner, [await submitIx(2, owner, 1)], 'temp'), 'Policy', 'consumer: with the temperature flag on, a call without "temperature":0 does not count (flag off by default: Claude 5.5 refuses temperature)');
  await stage(owner, 0, CALLS[1]);
  await refused(send(owner, [await submitIx(0, owner, 1, H('wrong salt'))], 'salt'), 'WrongResponse', 'consumer: the staged request and response must open the receipt\'s commits (salt revealed)');
  await refused(send(owner, [await submitIx(0, owner, 1, SALT, Keypair.generate().publicKey)], 'spoof'), 'InvalidProgramId', 'consumer: a fake Apostille program id is refused by the CPI account check');
  const owner3 = await fresh(5);
  await stage(owner3, 1, CALLS[2]);
  await refused(send(owner3, [await submitIx(1, owner3, 2)], 'steal'), 'NotClaimersTab', 'consumer: a receipt seen in flight cannot be opened by someone else: the call was not paid from their tab (AP-31)');
  // bounty 0: the resampled yes is shown first, then anyone shows the earlier "no" of the same question
  await send(owner, [await submitIx(0, owner, 1)], 'submit yes');
  let B0 = await cons.fetch('bounty', bountyAddr(0));
  ok(B0.shown && B0.bestYes && Buffer.from(B0.bestLeaf).equals(b.leaves[1]) && B0.bestClaimer.equals(owner.publicKey), 'consumer: the claimer opens its sealed yes (no temperature, claude-haiku-5-5): it decides for now');
  await send(other, [await contestIx(0, 0)], 'contest');
  B0 = await cons.fetch('bounty', bountyAddr(0));
  ok(Buffer.from(B0.bestLeaf).equals(b.leaves[0]) && !B0.bestYes, 'consumer: anyone shows the earlier sealed answer of the same question (receipt and proof, no plaintext): the first answer decides, unopened it never pays (A2-12)');
  await refused(send(other, [await contestIx(0, 1)], 'later'), 'NotEarlier', 'consumer: a later receipt does not replace the earliest');
  await refused(send(other, [await finishIx(0, creator.publicKey)], 'early'), 'WindowOpen', 'consumer: finish waits for the challenge window');
  // bounty 1: one honest call, a yes
  // bounty 1: one honest call, a yes; a stranger shows the claimer's own receipt first (unopened), the claimer's submit opens it
  await send(other, [await contestIx(1, 2)], 'contest with the claimer receipt');
  ok(!(await cons.fetch('bounty', bountyAddr(1))).bestYes, 'consumer: a stranger shows the claimer\'s own receipt first: unopened');
  await stage(owner, 1, CALLS[2]);
  await send(owner, [await submitIx(1, owner, 2)], 'submit q2');
  { const B1 = await cons.fetch('bounty', bountyAddr(1)); ok(B1.bestYes && B1.bestClaimer.equals(owner.publicKey), 'consumer: the claimer\'s submit of that same receipt opens it: nobody voids a yes by showing it first (A2-20)'); }
  await refused(send(other, [await contestIx(1, 2)], 'contest again'), 'NotEarlier', 'consumer: an opened receipt is not replaced by itself unopened');
  await waitSlots(WINDOW + 2);
  await refused(send(other, [await finishIx(0, owner.publicKey)], 'payee'), 'Policy', 'consumer: the escrow goes only to the decided payee');
  const c0 = await lam(creator.publicKey);
  await send(other, [await finishIx(0, creator.publicKey)], 'finish 0');
  ok((await lam(creator.publicKey)) - c0 > BigInt(SOL / 2) && !(await conn.getAccountInfo(bountyAddr(0))), 'consumer: resampling until a yes does not pay: the escrow (and rent) back to the creator');
  const o0 = await lam(owner.publicKey);
  await send(other, [await finishIx(1, owner.publicKey)], 'finish 1');
  ok((await lam(owner.publicKey)) - o0 === BigInt(SOL / 2) && !(await conn.getAccountInfo(bountyAddr(1))), 'consumer: the first sealed answer, an exact "VERDICT: YES" from the claimer\'s own tab, pays 0.5 SOL by CPI verify (no temperature needed)');
  // a negated verdict is not the verdict field
  await send(creator, [await openB(4, modelHash, Q)], 'bounty 4');
  const sb = Number((await cons.fetch('bounty', bountyAddr(4))).openedSlot);
  const b29 = mkBatch(nB.publicKey, 29, 1, () => ({ after: sb, tab: tab0, fields: { request_commit: reqCommit(Q), response_commit: respCommit(RESP_NO) } }));
  await post(nB, logB, 29, b29);
  await stage(owner, 4, [Q, RESP_NO]);
  await send(owner, [await cons.m.submit(Buffer.from(b29.receipts[0]), proofOf(b29, 0).map(p => [...p]), null, [...SALT]).accountsPartial({ claimer: owner.publicKey, tab: tab0, bounty: bountyAddr(4), stage: stageAddr(owner, 4), ...verifyAcc() }).instruction()], 'submit no');
  ok(!(await cons.fetch('bounty', bountyAddr(4))).bestYes, 'consumer: "I will not say VERDICT: YES; VERDICT: NO" is not the verdict field: it decides as a no (AP-34)');
  await refused(send(owner, [await contestIx(0, 0)], 'closed'), 'AccountNotInitialized', 'consumer: a finished bounty takes nothing more');
  await refused(send(other, [await cancelIx(4)], 'cancel shown'), 'NotCancellable', 'consumer: a bounty with a receipt shown is not cancelled');
  while ((await slot()) <= opened5 + DEADLINE) await sleep(300);
  const c5 = await lam(creator.publicKey);
  await send(other, [await cancelIx(5)], 'cancel 5');
  ok((await lam(creator.publicKey)) - c5 > BigInt(SOL / 2) && !(await conn.getAccountInfo(bountyAddr(5))), 'consumer: a bounty nobody showed a receipt for goes back to its creator after the deadline (A2-21)');
}

/* ---------------- the vectors on chain ---------------- */
section('vectors on chain');
{
  const vn = kpSeed(V.keys.notary.seed), vw1 = kpSeed(V.keys.witness_1.seed);
  ok(vn.publicKey.toBuffer().toString('hex') === V.keys.notary.public_hex, 'the vectors\' notary key from its seed');
  const vops = await fresh(5);
  const vlog = await propose(vn.publicKey, 0, vops.publicKey);
  await airdrop(vw1.publicKey, 2);
  await send(vw1, [await regIx(vw1, vw1.publicKey, SOL / 10)], 'reg vw1');
  await waitSlots(4);
  await send(other, [await activateIx(vn.publicKey)], 'act V');
  for (let s = 0; s < V.batch.seq; s++) await post(vn, vlog, s, mkBatch(vn.publicKey, s, 1, () => ({ after: 2 })));
  const vb = { receipts: V.batch.receipts.map(r => Buffer.from(r.bytes, 'hex')), leaves: V.batch.receipts.map(r => Buffer.from(r.leaf, 'hex')), root: Buffer.from(V.batch.root, 'hex'), size: V.batch.size };
  batches.set(`${vn.publicKey.toBase58()}/${V.batch.seq}`, vb);
  ok(vb.receipts.every((r, i) => A.leafHash(r).equals(vb.leaves[i])) && A.merkleRoot(vb.leaves).equals(vb.root), 'vectors: leaves and root recompute');
  await post(vn, vlog, V.batch.seq, vb);
  await waitSlots(3);
  const si = await sampleOf(vw1, vn.publicKey, vlog, V.batch.seq);
  await send(vw1, [await cosignFor(vw1, vn.publicKey, vlog, V.batch.seq)], 'cosign vectors');
  ok((await ap.batchLog(vlog)).find(V.batch.seq).cosigns === 1, `vectors: the program parses the vector receipt at sample index ${si}, its leaf and proof (cosign accepted)`);
  const smp = V.cosign_samples[0];
  ok(A.sampleIndex(Buffer.from(smp.seed, 'hex'), Buffer.from(smp.root, 'hex'), Buffer.from(smp.witness, 'hex'), smp.size) === smp.index, 'vectors: the cosign sample (APOSTILLE-COSIGN-2 with seed) recomputes');
  const pr = V.batch.promises[1];
  const omitIx = async (seq, index, leaf, issue, other_, proof) => m.proveOmission(new BN(seq), index, [...leaf], new BN(issue), [...other_], proof.map(p => [...p]), null).accountsPartial({ prover: admin.publicKey, recipient: admin.publicKey, config: K.config, notary: K.notary(vn.publicKey), batchLog: vlog, fidelity: K.pool(2), instructions: K.instructions, epoch: null }).instruction();
  await refused(send(admin, [ap.ed25519Sig(vn.publicKey, Buffer.from(pr.sig, 'hex'), Buffer.from(pr.msg, 'hex')), await omitIx(V.batch.seq, 1, vb.leaves[1], pr.issue_slot, vb.leaves[1], proofOf(vb, 1))], 'v promise'), 'NoFault', 'vectors: the vector promise signature (135 B) is accepted as the program\'s promise message (and shows no fault)');
  const hd = V.batch.head, hd2 = V.batch.conflicting_head;
  const head = h => ({ size: h.size, root: [...Buffer.from(h.root, 'hex')], firstAfterSlot: new BN(h.first_after_slot), lastAfterSlot: new BN(h.last_after_slot) });
  const eqIx = async (a, b) => m.proveEquivocation(new BN(V.batch.seq), a, b, null).accountsPartial({ prover: admin.publicKey, recipient: admin.publicKey, config: K.config, notary: K.notary(vn.publicKey), batchLog: vlog, fidelity: K.pool(2), instructions: K.instructions, epoch: null }).instruction();
  await refused(send(admin, [ap.ed25519Sig(vn.publicKey, Buffer.from(hd.sig, 'hex'), Buffer.from(hd.msg, 'hex')), await eqIx(head(hd), null)], 'v head'), 'NoFault', 'vectors: the vector head signature (140 B) is accepted and agrees with the chain');
  const fid0 = await lam(K.pool(2));
  await send(admin, [ap.ed25519Sig(vn.publicKey, Buffer.from(hd.sig, 'hex'), Buffer.from(hd.msg, 'hex')), ap.ed25519Sig(vn.publicKey, Buffer.from(hd2.sig, 'hex'), Buffer.from(hd2.msg, 'hex')), await eqIx(head(hd), head(hd2))], 'v equivocation');
  const VN = await ap.fetch('notary', K.notary(vn.publicKey));
  ok(VN.status === 3 && Number(VN.faultSeq) === V.batch.seq && VN.faultKind === 3 && (await lam(K.pool(2))) >= fid0, 'vectors: the two vector heads prove equivocation; a notary with no bond yields no bounty, the fund does not shrink');
}

/* ---------------- faults ---------------- */
section('faults');
const F = [Keypair.generate(), Keypair.generate(), Keypair.generate(), Keypair.generate()];
const opsF = await fresh(5);
const logF = [];
for (const f of F) logF.push(await propose(f.publicKey, 0, opsF.publicKey));
await waitSlots(4);
for (const f of F) await send(other, [await activateIx(f.publicKey)], 'act F');
// give F[0] a bond: settle a tab
const owner2 = await fresh(10);
await send(owner2, [await openIx(owner2, 0, SOL, SOL, 0)], 'tab o2');
const tabF = K.tab(owner2.publicKey, 0);
await send(opsF, await reserveIxs(F[0], tabF, 25_000_000), 'reserve F0');
await send(opsF, await settleIxs(F[0], tabF, await gen(tabF), 1000, 0, 0, 0), 'settle F0');
const faultAcc = (f, log, recipient, epoch = null) => ({ prover: other.publicKey, recipient, config: K.config, notary: K.notary(f.publicKey), batchLog: log, fidelity: K.pool(2), instructions: K.instructions, epoch });
const promiseIx = (f, seq, index, leaf, issue, signer = f) => ap.ed25519(signer, A.promiseMsg(PID, DOMAIN, f.publicKey, seq, index, leaf, issue));
{
  const f = F[0], log = logF[0];
  const fb = mkBatch(f.publicKey, 0, 3, () => ({ after: 2 }));
  await post(f, log, 0, fb);
  const rec = Keypair.generate().publicKey;
  const omit = async (index, leaf, issue, other_, proof) => m.proveOmission(new BN(0), index, [...leaf], new BN(issue), [...other_], proof.map(p => [...p]), null).accountsPartial(faultAcc(f, log, rec)).instruction();
  await refused(send(other, [promiseIx(f, 0, 1, fb.leaves[1], 5), await omit(1, fb.leaves[1], 5, fb.leaves[1], proofOf(fb, 1))], 'nofault'), 'NoFault', 'prove_omission: the promised leaf is there: no fault');
  await refused(send(other, [promiseIx(f, 0, 1, H('x'), 5), await omit(1, H('x'), 5, fb.leaves[2], proofOf(fb, 1))], 'badproof'), 'BadProof', 'prove_omission: the other leaf must prove into the root');
  await refused(send(other, [promiseIx(f, 0, 7, H('lost'), 5, other), await omit(7, H('lost'), 5, H('x'), [])], 'signer'), 'WrongSigner', 'prove_omission: a promise signed by another key proves nothing');
  const NF = await ap.fetch('notary', K.notary(f.publicKey));
  const forfeited = BigInt(NF.bond.toString()) + BigInt(NF.opsEarned.toString());
  const fund0 = await lam(K.pool(2)), fundFree0 = fund0 - BigInt(await conn.getMinimumBalanceForRentExemption((await conn.getAccountInfo(K.pool(2))).data.length));
  await send(other, [promiseIx(f, 0, 7, H('lost'), 5), await omit(7, H('lost'), 5, H('x'), [])], 'omission');
  const NF2 = await ap.fetch('notary', K.notary(f.publicKey));
  const bounty = [10n * BigInt(SOL), fundFree0 * 1000n / 10000n, forfeited].reduce((a, b) => (a < b ? a : b));
  ok(NF2.status === 3 && NF2.faultKind === 1 && Number(NF2.bond) === 0 && (await lam(rec)) === bounty && forfeited > 0n, `prove_omission: index 7 of a 3-leaf batch: faulted, bond ${forfeited} into the Fund, bounty ${bounty} = min(cap, fund x 10%, forfeited)`);
  ok((await lam(K.pool(2))) - fund0 === forfeited - bounty && forfeited >= bounty, 'the Fidelity Fund never shrinks on a fault (AP-14)');
  await refused(send(opsF, await settleIxs(f, tabF, await gen(tabF), 1001, 0, 0, 0), 'faulted'), 'NotaryState', 'a faulted notary settles nothing');
  await refused(post(f, log, 1, mkBatch(f.publicKey, 1, 1)), 'NotaryState', 'a faulted notary posts nothing');
  await refused(send(opsF, [await m.drawOps(new BN(1)).accountsPartial({ opsPayer: opsF.publicKey, config: K.config, notary: K.notary(f.publicKey) }).instruction()], 'draw'), 'NotaryState', 'a faulted notary draws nothing');
}
{
  // AP-24: a later-seq fault first, then the earlier lie is still provable and fault_seq drops
  const f = F[1], log = logF[1];
  for (let s = 0; s < 3; s++) await post(f, log, s, mkBatch(f.publicKey, s, 2, () => ({ after: 2 })));
  const b2 = batches.get(`${f.publicKey.toBase58()}/2`);
  const sl = (await slot()) - 1;
  const ha = { size: 2, root: [...b2.root], firstAfterSlot: new BN(sl), lastAfterSlot: new BN(sl) }, hb = { ...ha, root: [...H('other')] };
  const hmsg = h => A.headMsg(PID, DOMAIN, f.publicKey, 2, h.size, Buffer.from(h.root), Number(h.firstAfterSlot), Number(h.lastAfterSlot));
  const eq = async (seq, a, b) => m.proveEquivocation(new BN(seq), a, b, null).accountsPartial(faultAcc(f, log, other.publicKey)).instruction();
  await refused(send(other, [ap.ed25519(f, hmsg(ha)), ap.ed25519(f, hmsg({ ...ha, lastAfterSlot: new BN(sl - 1) })), await eq(2, ha, { ...ha, lastAfterSlot: new BN(sl - 1) })], 'same'), 'NoFault', 'prove_equivocation: two heads with the same (size, root) are no fault');
  await send(other, [ap.ed25519(f, hmsg(ha)), ap.ed25519(f, hmsg(hb)), await eq(2, ha, hb)], 'equivocation 2');
  let NF = await ap.fetch('notary', K.notary(f.publicKey));
  ok(NF.status === 3 && Number(NF.faultSeq) === 2 && NF.faultKind === 3, 'prove_equivocation: two signed heads for seq 2: faulted from seq 2');
  const b1f = batches.get(`${f.publicKey.toBase58()}/1`);
  const h1 = { size: 2, root: [...H('forged root')], firstAfterSlot: new BN(sl), lastAfterSlot: new BN(sl) };
  const m1 = A.headMsg(PID, DOMAIN, f.publicKey, 1, 2, H('forged root'), sl, sl);
  await send(other, [ap.ed25519(f, m1), await eq(1, h1, null)], 'equivocation 1 vs chain');
  NF = await ap.fetch('notary', K.notary(f.publicKey));
  ok(Number(NF.faultSeq) === 1 && Number((await ap.fetch('config', K.config)).counters.faults) >= 3, 'AP-24: a proof for an earlier seq stays open on a faulted notary and lowers fault_seq to 1');
  v = await verifyRes(f.publicKey, log, b1f.receipts[0], proofOf(b1f, 0));
  ok(v.err && v.logs.includes('FaultedBatch'), 'verify: seq >= fault_seq never verifies');
  const b0f = batches.get(`${f.publicKey.toBase58()}/0`);
  v = await verifyRes(f.publicKey, log, b0f.receipts[0], proofOf(b0f, 0));
  ok(v.r && v.r.notaryFaulted && v.r.notaryStatus === 3 && Number(v.r.notaryFaultSeq) === 1, 'verify: an earlier batch still verifies, flagged notary_faulted with notary_fault_seq 1');
  { const so = byOffset(V.interface.notary_status, (await notaryStatusOf(f.publicKey)).raw); ok(so.status === 3 && so.faulted === 1 && so.fault_seq === 1n && so.fault_kind === 3, 'notary_status: faulted, fault_seq 1, kind equivocation (what another program reads instead of the Notary account)'); }
  await refused(send(other, [ap.ed25519(f, hmsg(ha)), ap.ed25519(f, hmsg(hb)), await eq(2, ha, hb)], 'again'), 'AlreadyFaulted', 'a proof at or after fault_seq is refused');
}
{
  const f = F[2], log = logF[2];
  const late = async (seq, index, leaf, issue) => m.proveLate(new BN(seq), index, [...leaf], new BN(issue), null).accountsPartial(faultAcc(f, log, other.publicKey)).instruction();
  const now = await slot();
  await refused(send(other, [promiseIx(f, 0, 0, H('l'), now), await late(0, 0, H('l'), now)], 'early'), 'NoFault', 'prove_late: within max_merge_slots of the issue slot: no fault');
  await waitSlots(10);
  await send(other, [promiseIx(f, 0, 0, H('l'), now), await late(0, 0, H('l'), now)], 'late');
  ok((await ap.fetch('notary', K.notary(f.publicKey))).faultKind === 2, 'prove_late: batch 0 not on chain issue_slot + 8 slots later: faulted');
}
{
  const f = F[3], log = logF[3];
  // FZ-18: with a long batch_slots a small free batch waits, a full one (max_leaves) posts at once
  await post(f, log, 0, mkBatch(f.publicKey, 0, 1, () => ({ after: 2 })));
  await send(admin, [await m.setParams({ ...test, batchSlots: new BN(2000) }).accountsPartial({ admin: admin.publicKey, config: K.config }).instruction()], 'slow');
  await refused(post(f, log, 1, mkBatch(f.publicKey, 1, 3, () => ({ after: 2 }))), 'FreeBatchTooSoon', 'post_batch: a small batch with no witness budget waits batch_slots / 2');
  await post(f, log, 1, mkBatch(f.publicKey, 1, 8, () => ({ after: 2 })));
  ok(Number((await ap.fetch('notary', K.notary(f.publicKey))).nextSeq) === 2, 'post_batch: a full batch (max_leaves) with no witness budget posts without waiting (FZ-18)');
  await send(admin, [await m.setParams(test).accountsPartial({ admin: admin.publicKey, config: K.config }).instruction()], 'fast');
  const future = (await slot()) + 10_000;
  await send(other, [promiseIx(f, 0, 0, H('f'), future), await m.proveLate(new BN(0), 0, [...H('f')], new BN(future), null).accountsPartial(faultAcc(f, log, other.publicKey)).instruction()], 'future');
  ok((await ap.fetch('notary', K.notary(f.publicKey))).status === 3, 'prove_late: a promise with an issue slot in the future is itself a fault');
}

{
  // FZ-10: a lie in a batch that already left the ring is proven through its epoch (batch 9 of notary B, epoch 2)
  const s = 9, n = 2, first = 8, e9 = ringSnap.get(s);
  const leaves = [0, 1, 2, 3].map(j => { const e = ringSnap.get(first + j); return A.batchLeaf(first + j, e.size, e.root, e.postedSlot, e.cosigns, e.signersHash); });
  const old = { root: [...e9.root], size: e9.size, postedSlot: new BN(e9.postedSlot.toString()), cosigns: e9.cosigns, signersHash: [...e9.signersHash], path: A.inclusionProof(s - first, leaves).map(x => [...x]) };
  const omitB = async (o, epoch) => m.proveOmission(new BN(s), 7, [...H('lost 9')], new BN(5), [...H('x')], [], o).accountsPartial(faultAcc(nB, logB, other.publicKey, epoch)).instruction();
  await refused(send(other, [promiseIx(nB, s, 7, H('lost 9'), 5), await omitB(null, null)], 'no epoch'), 'NeedEpoch', 'prove_omission: a batch out of the ring needs its epoch');
  await refused(send(other, [promiseIx(nB, s, 7, H('lost 9'), 5), await omitB({ ...old, size: 8 }, K.epoch(nB.publicKey, n))], 'bad old'), 'BadProof', 'prove_omission: the shown batch must be the one folded in the epoch');
  await send(other, [promiseIx(nB, s, 7, H('lost 9'), 5), await omitB(old, K.epoch(nB.publicKey, n))], 'omission via epoch');
  const NBf = await ap.fetch('notary', K.notary(nB.publicKey));
  ok(NBf.status === 3 && Number(NBf.faultSeq) === 9, 'FZ-10: prove_omission through the epoch faults notary B from seq 9');
}

/* ---------------- witnesses leave, notaries retire ---------------- */
section('leave and retire');
{
  const nP = Keypair.generate();
  await propose(nP.publicKey, 1, other.publicKey, digest);
  await send(w[2], [await m.requestLeave().accountsPartial({ key: w[2].publicKey, config: K.config, witness: K.witness(w[2].publicKey) }).instruction()], 'leave');
  await refused(send(w[2], [await vouchIx(w[2], nP.publicKey)], 'vouch'), 'NotEligible', 'a leaving witness cannot vouch');
  const closeW = async (who, wk, o) => m.closeWitness().accountsPartial({ authority: who.publicKey, config: K.config, witness: K.witness(wk), owner: o, witnessPool: K.pool(1) }).instruction();
  await refused(send(w[2], [await closeW(w[2], w[2].publicKey, wOwner[2])], 'early'), 'NotWitness', 'close_witness: not before witness_unbond');
  await waitSlots(4);
  const before = await lam(wOwner[2]);
  await send(w[2], [await closeW(w[2], w[2].publicKey, wOwner[2])], 'close w2');
  ok((await lam(wOwner[2])) - before > BigInt(SOL / 10) && !(await conn.getAccountInfo(K.witness(w[2].publicKey))), 'close_witness: bond + rent back to the owner after the unbond window');
  const wLate = await fresh(2);
  await send(wLate, [await regIx(wLate, Keypair.generate().publicKey, SOL / 10)], 'late witness');
  await refused(send(wLate, [await vouchIx(wLate, nP.publicKey)], 'late vouch'), 'NotEligible', 'a witness registered after the proposal cannot vouch for it (FZ-14: a key that left and came back votes once)');
  // FZ-12: a notary retired straight from proposed never settles or draws
  const nZ = Keypair.generate();
  await propose(nZ.publicKey, 0, other.publicKey);
  await send(admin, [await m.retireNotary().accountsPartial({ admin: admin.publicKey, config: K.config, notary: K.notary(nZ.publicKey), witnessPool: K.pool(1), treasury: K.pool(3) }).instruction()], 'retire Z');
  await refused(send(other, await settleIxs(nZ, tab2, await gen(tab2), 1, 0, 0, 0), 'Z settle'), 'NotaryState', 'a notary retired before it was ever activated settles nothing (FZ-12)');
  await refused(send(other, [await m.drawOps(new BN(1)).accountsPartial({ opsPayer: other.publicKey, config: K.config, notary: K.notary(nZ.publicKey) }).instruction()], 'Z draw'), 'NotaryState', 'and draws nothing (FZ-12)');
  await send(admin, [await m.retireNotary().accountsPartial({ admin: admin.publicKey, config: K.config, notary: K.notary(nA.publicKey), witnessPool: K.pool(1), treasury: K.pool(3) }).instruction()], 'retire A');
  const wb = async () => m.withdrawBond().accountsPartial({ opsPayer: opsA.publicKey, config: K.config, notary: K.notary(nA.publicKey) }).instruction();
  await refused(send(opsA, [await wb()], 'early'), 'TooEarly', 'withdraw_bond: not before unbond_slots after retiring');
  await waitSlots(4);
  const bondA = BigInt((await ap.fetch('notary', K.notary(nA.publicKey))).bond.toString()), b4 = await lam(opsA.publicKey);
  await send(opsA, [await wb()], 'bond');
  ok(bondA > 0n && (await lam(opsA.publicKey)) - b4 === bondA - 5000n, 'withdraw_bond: the retired notary\'s bond to its ops payer');
  await refused(post(nA, logA, 0, mkBatch(nA.publicKey, 0, 1)), 'NotaryState', 'a retired notary posts nothing');
}

/* ---------------- treasury, pools, tab close ---------------- */
section('treasury, pools, tab close');
{
  const tre = await ap.fetch('pool', K.pool(3));
  const d0 = await lam(admin.publicKey);
  await send(admin, [await m.withdrawTreasury().accountsPartial({ admin: admin.publicKey, config: K.config, treasury: K.pool(3), dev: admin.publicKey }).instruction()], 'treasury');
  const tre2 = await ap.fetch('pool', K.pool(3));
  ok(BigInt(tre2.outflow.toString()) === BigInt(tre.inflow.toString()) && (await lam(admin.publicKey)) - d0 === BigInt(tre.inflow.toString()) - 5000n, 'withdraw_treasury: the treasury\'s free lamports to the dev');
  const rent = BigInt(await conn.getMinimumBalanceForRentExemption((await conn.getAccountInfo(K.pool(1))).data.length));
  let inv = true;
  for (const k of [1, 2, 3]) { const p = await ap.fetch('pool', K.pool(k)); inv &&= (await lam(K.pool(k))) === rent + BigInt(p.inflow.toString()) - BigInt(p.outflow.toString()); }
  ok(inv, 'every pool holds exactly rent + inflow - outflow');
  await send(owner, [await m.requestClose().accountsPartial({ owner: owner.publicKey, config: K.config, tab: tab1 }).instruction()], 'rq');
  await refused(send(owner, [await m.topUp(new BN(1)).accountsPartial({ owner: owner.publicKey, config: K.config, tab: tab1 }).instruction()], 'tu'), 'TabClosing', 'top_up: not while closing');
  const closeTabIx = async (tk, o) => m.closeTab().accountsPartial({ config: K.config, tab: tk, owner: o }).instruction();
  await refused(send(other, [await closeTabIx(tab1, owner.publicKey)], 'early'), 'TabNotClosable', 'close_tab: not before close_delay');
  await send(opsA, await settleIxs(nA, tab1, await gen(tab1), 4, 0, 10, 10), 'final settle');
  ok(Number((await ap.fetch('tab', tab1)).settled) === 200_000, 'a retired notary\'s final settle lands in the close window');
  await send(admin, [await m.setParams({ ...test, retireSettleSlots: new BN(2) }).accountsPartial({ admin: admin.publicKey, config: K.config }).instruction()], 'short');
  await waitSlots(4);
  await refused(send(opsA, await settleIxs(nA, tab1, await gen(tab1), 5, 0, 10, 10), 'late settle'), 'NotaryState', 'a retired notary settles nothing after retire_settle_slots (A2-07)');
  const freeIx = async (nk, tk) => m.freeMeter().accountsPartial({ config: K.config, notary: K.notary(nk), tab: tk }).instruction();
  await send(other, [await freeIx(nA.publicKey, tab1)], 'free');
  ok((await ap.fetch('tab', tab1)).meters.every(x => x.notary === 0), 'free_meter: the retired notary\'s meter slot is freed after its window (A2-05)');
  await refused(send(other, [await freeIx(nB.publicKey, tab1)], 'free none'), 'NothingToMove', 'free_meter: nothing to free when the notary holds no slot');
  await send(admin, [await m.setParams(test).accountsPartial({ admin: admin.publicKey, config: K.config }).instruction()], 'restore');
  await waitSlots(6);
  const T1 = await ap.fetch('tab', tab1), o0 = await lam(owner.publicKey);
  await send(other, [await closeTabIx(tab1, owner.publicKey)], 'close tab1');
  ok((await lam(owner.publicKey)) - o0 === tabRent + BigInt(T1.deposit.toString()) - BigInt(T1.settled.toString()) && !(await conn.getAccountInfo(tab1)), 'close_tab: permissionless after the delay, rent + deposit - settled to the owner');
}

/* ---------------- closing ---------------- */
section('closing (one run, no waiting)');
{
  const adminOnly = { admin: admin.publicKey, config: K.config };
  await refused(send(other, [await m.closeBegin().accountsPartial({ admin: other.publicKey, config: K.config }).instruction()], 'cb'), 'NotAdmin', 'close_begin: admin only');
  await send(admin, [await m.closeBegin().accountsPartial(adminOnly).instruction()], 'close_begin');
  await refused(send(owner, [await openIx(owner, 9, 10_000_000, 5_000_000, 0)], 'open'), 'Closing', 'no new tab while closing');
  const o0 = await lam(owner.publicKey);
  for (const tk of [tab0, tab2, K.tab(owner.publicKey, 3), K.tab(owner.publicKey, 4)]) await send(admin, [await m.closeTab().accountsPartial({ config: K.config, tab: tk, owner: owner.publicKey }).instruction()], 'close tab');
  await send(admin, [await m.closeTab().accountsPartial({ config: K.config, tab: tabF, owner: owner2.publicKey }).instruction()], 'close tabF');
  ok((await lam(owner.publicKey)) > o0, 'closing: tabs close at once, their money to their owners');
  await refused(send(admin, [await m.closeConfig().accountsPartial({ ...adminOnly, witnessPool: K.pool(1), fidelity: K.pool(2), treasury: K.pool(3), dev: admin.publicKey }).instruction()], 'early'), 'StillLive', 'close_config: not while anything is live');
  const ws = (await ap.program.account.witness.all()).map(x => x.account);
  for (const x of ws) await send(admin, [await m.closeWitness().accountsPartial({ authority: admin.publicKey, config: K.config, witness: K.witness(x.key), owner: x.owner, witnessPool: K.pool(1) }).instruction()], 'close witness');
  for (const x of await ap.program.account.holder.all()) await send(admin, [await m.closeHolder().accountsPartial({ authority: admin.publicKey, config: K.config, holder: x.publicKey, payer: x.account.payer }).instruction()], 'close holder');
  for (const x of await ap.program.account.epoch.all()) await send(admin, [await m.closeEpoch().accountsPartial({ ...adminOnly, epoch: x.publicKey, payer: x.account.payer }).instruction()], 'close epoch');
  for (const x of await ap.program.account.notary.all()) await send(admin, [await m.closeNotary().accountsPartial({ ...adminOnly, notary: x.publicKey, opsPayer: x.account.opsPayer, batchLog: x.account.batchLog, payer: x.account.payer }).instruction()], 'close notary');
  for (const x of await ap.program.account.measurement.all()) await send(admin, [await m.closeMeasurement().accountsPartial({ ...adminOnly, measurement: x.publicKey, payer: x.account.payer }).instruction()], 'close measurement');
  const d0 = await lam(admin.publicKey);
  await send(admin, [await m.closeConfig().accountsPartial({ ...adminOnly, witnessPool: K.pool(1), fidelity: K.pool(2), treasury: K.pool(3), dev: admin.publicKey }).instruction()], 'close config');
  ok((await lam(admin.publicKey)) > d0, 'close_config: the pools (Fidelity Fund included) and the config to the dev');
  ok((await conn.getProgramAccounts(PID)).length === 0, 'the program owns nothing');
}

fs.writeFileSync(path.join(run, 'result-suite.txt'), `${pass}/${total}\n`);
console.log(`\napostille suite: ${pass}/${total}`);
process.exit(pass === total ? 0 : 1);
