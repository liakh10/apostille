// Audit 2 (independent second audit), round 3: on-chain proofs on a local validator with the quick build of the frozen interface
// (program bb32e86, gateway 0698675, verifier 8c62250, examples 5de078d), run by `zsh audit2/test/chain.sh run`.
// The gateway's own Meter (gateway/src/meter.mjs) reads the tabs from the chain and signs reserve and settle messages; the log's Settler
// submits them where it applies; the bounty (programs/consumer) and the resolver (examples/programs/resolver) are the built programs.
//   A2-04/16  per-notary reservations: two notaries race for one tab, each admits exactly its reservation; replay / rollback / wrong
//             generation of the cumulative reserve message; a closing tab; free_meter releases a retired notary's reservation.
//             Residual: with the default step (200 calls) a tab of <= 200 calls is taken whole by the first notary.
//   A2-17     the settler passes the Holder: exempt calls are counted.
//   A2-18     a batch without witness budget is rate-limited; residuals: a dust budget lifts the limit, full batches are not exempt.
//   A2-11     reopened in the new rule: batch_slots / 2 above max_merge_slots forces an honest notary late.
//   A2-19 NEW an owner lowers daily_cap (set_tab) after the calls and closes: the settle moves one call, the deposit comes back.
//   A2-20 NEW bounty: anyone `contest`s with the claimer's own receipt before its `submit`: the first sealed yes never pays.
//   A2-21 NEW bounty: receipts of two notaries are ordered by per-notary batch_seq; a bounty nobody shows a receipt for is locked.
//   A2-22 NEW resolver: "the earliest sealed answer wins" cannot be enforced: only the caller can open an earlier answer.
//   interface: verify returns 401 B version 2 and notary_status 79 B version 1, both as the Apostille program's return data.
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';

const here = path.dirname(fileURLToPath(import.meta.url));
const R = path.resolve(here, '../..');
const require = createRequire(path.join(R, 'program/ops.mjs'));
const { web3, makeAp, makeSender, loadKey, sleep, bs58 } = await import(path.join(R, 'program/ops.mjs'));
const A = await import(path.join(R, 'program/lib/bytes.mjs'));
const { Meter } = await import(path.join(R, 'gateway/src/meter.mjs'));
const { ChainTabSource } = await import(path.join(R, 'gateway/src/chain.mjs'));
const { tabMessage, privateKeyFromSeed, sign } = await import(path.join(R, 'gateway/src/receipt.mjs'));
const { b64u } = await import(path.join(R, 'gateway/src/b58.mjs'));
const { Chain, Keypair: LogKeypair } = await import(path.join(R, 'log/lib/chain.mjs'));
const { Settler } = await import(path.join(R, 'log/lib/settler.mjs'));
const { BN } = require('@coral-xyz/anchor');
const spl = require('@solana/spl-token');
const { Connection, Keypair, PublicKey, LAMPORTS_PER_SOL: SOL } = web3;

const WORK = process.env.AP2_WORK || '/Users/artem/Desktop/sol/scratchpad/apostille-audit2';
const RPC = 'http://127.0.0.1:50899';
const conn = new Connection(RPC, 'confirmed');
let pass = 0, total = 0;
const results = [];
const ok = (cond, name, extra = '') => { total++; results.push(`${cond ? 'ok  ' : 'FAIL'} ${name}`); if (cond) { pass++; console.log('  ok   ' + name); } else console.log('  FAIL ' + name + (extra ? '  ' + String(extra).slice(0, 900) : '')); };
const section = s => { console.log(`\n${s}`); results.push(`\n${s}`); };
const lam = async a => BigInt(await conn.getBalance(new PublicKey(a), 'confirmed'));
const airdrop = async (k, s) => conn.confirmTransaction(await conn.requestAirdrop(new PublicKey(k), s * SOL), 'confirmed');
const slot = async () => conn.getSlot('confirmed');
const waitSlots = async n => { const s0 = await slot(); while ((await slot()) < s0 + n) await sleep(150); };
const H = s => A.sha256(s);
const fresh = async (s = 20) => { const k = Keypair.generate(); await airdrop(k.publicKey, s); return k; };

const admin = loadKey(path.join(WORK, 'authority.json'));
await airdrop(admin.publicKey, 500);
const ap = makeAp(conn, admin.publicKey);
const { K, PID, m } = ap;
const cons = makeAp(conn, admin.publicKey, path.join(R, 'program/idl/consumer.json'));
const reso = makeAp(conn, admin.publicKey, path.join(R, 'examples/target/idl/resolver.json'));
const senders = new Map();
const as = kp => { if (!senders.has(kp)) senders.set(kp, makeSender(conn, kp.publicKey, { local: true, signer: kp, quiet: true })); return senders.get(kp); };
const send = (kp, ixs, label, extra = [], units = 1_000_000) => as(kp)(ixs, label, { extra, units });
const errText = e => e.message + '\n' + (e.logs || []).join('\n');
const refused = async (p, needle, name) => { try { await p; ok(false, name, 'not refused'); return null; } catch (e) { const t = errText(e); ok(t.includes(needle), name, t.slice(0, 600)); return t; } };
const refusedMeter = async (p, code, name) => { try { await p; ok(false, name, 'admitted'); } catch (e) { ok(e.code === code, name, `${e.code} ${e.message}`); } };
const simulate = async ixs => {
  const { blockhash } = await conn.getLatestBlockhash('confirmed');
  const tx = new web3.VersionedTransaction(new web3.TransactionMessage({ payerKey: admin.publicKey, recentBlockhash: blockhash, instructions: [web3.ComputeBudgetProgram.setComputeUnitLimit({ units: 600_000 }), ...ixs] }).compileToV0Message());
  return (await conn.simulateTransaction(tx, { sigVerify: false })).value;
};

/* ---------------- setup ---------------- */
section('setup');
const DOMAIN = Buffer.from(bs58.decode(await conn.getGenesisHash()));
await send(admin, [await m.initConfig([...DOMAIN]).accountsPartial({ admin: admin.publicKey, config: K.config, witnessPool: K.pool(1), fidelity: K.pool(2), treasury: K.pool(3), programData: K.programData }).instruction()], 'init');
let cfg = await ap.fetch('config', K.config);
const DAY = 100_000;
const params = {
  ...cfg.params, closeDelay: new BN(5), maxMergeSlots: new BN(12), cosignWindow: new BN(15), epochBatches: 4, measurementDelay: new BN(3), notaryDelay: new BN(3),
  unbondSlots: new BN(3), witnessUnbond: new BN(3), vouchAge: new BN(0), maxLeaves: 8, batchSlots: new BN(16), bondTarget: new BN(SOL / 10),
  daySlots: new BN(DAY), exemptSlots: new BN(1_000), exemptQuota: 2, retireSettleSlots: new BN(10),
};
const setParams = async p => send(admin, [await m.setParams(p).accountsPartial({ admin: admin.publicKey, config: K.config }).instruction()], 'params');
await setParams(params);
const mint = await spl.createMint(conn, admin, admin.publicKey, null, 6);
await send(admin, [await m.setRootMint().accountsPartial({ admin: admin.publicKey, config: K.config, mint }).instruction()], 'root mint');
const N = [], ops = await fresh(20), logs = [];
for (let i = 0; i < 4; i++) {
  const nk = Keypair.generate(), log = Keypair.generate();
  await send(admin, [await ap.createBatchLogIx(admin.publicKey, log.publicKey, 'quick'), await m.proposeNotary(nk.publicKey, 0, [...Buffer.alloc(32)], [...H('q' + i)], ops.publicKey).accountsPartial({ admin: admin.publicKey, config: K.config, notary: K.notary(nk.publicKey), batchLog: log.publicKey, measurement: null }).instruction()], 'propose ' + i, [log]);
  N.push(nk); logs.push(log.publicKey);
}
await waitSlots(4);
await send(admin, await Promise.all(N.map(nk => m.activateNotary().accountsPartial({ config: K.config, notary: K.notary(nk.publicKey), measurement: null }).instruction())), 'activate');
ok((await Promise.all(N.map(nk => ap.fetch('notary', K.notary(nk.publicKey))))).every((x, i) => x.status === 1 && x.index === i) && Buffer.from((await ap.fetch('config', K.config)).domain).equals(DOMAIN), 'frozen interface build: config with the cluster domain, four grade B notaries active');

const openTab = async (o, id, dep, cap = SOL) => {
  const session = Keypair.generate();
  await send(o, [await m.openTab(new BN(id), new BN(dep), [...A.sha256(session.publicKey.toBuffer())], new BN(cap), 0).accountsPartial({ owner: o.publicKey, config: K.config, tab: K.tab(o.publicKey, id) }).instruction()], 'open tab');
  return { owner: o, id, key: K.tab(o.publicKey, id), session };
};
const token = tab => {
  const priv = privateKeyFromSeed(tab.session.secretKey.subarray(0, 32));
  const exp = 10_000_000n, eb = Buffer.alloc(8); eb.writeBigUInt64LE(exp);
  const sig = sign(priv, tabMessage(PID.toBuffer(), DOMAIN, tab.key.toBuffer(), tab.session.publicKey.toBuffer(), exp));
  return b64u(Buffer.concat([tab.key.toBuffer(), tab.session.publicKey.toBuffer(), eb, sig]));
};
const meterOf = (i, extra = {}) => {
  const priv = privateKeyFromSeed(N[i].secretKey.subarray(0, 32));
  const notary = { pub: N[i].publicKey.toBuffer(), programId: PID.toBuffer(), domain: DOMAIN, grade: 'B', sign: msg => sign(priv, msg) };
  return new Meter({ dir: fs.mkdtempSync(path.join(os.tmpdir(), 'audit2-meter-')), tabs: new ChainTabSource({ rpc: RPC, programId: PID.toBuffer(), ttlMs: 0 }), notary, notaryIndex: i, configFee: 50_000n, exemptQuota: 2, daySlots: BigInt(DAY), ...extra });
};
const call = async (meter, tab) => { const t = await meter.authorize(token(tab), BigInt(await slot())); meter.charge(t, crypto.randomBytes(32), { usageIn: 10, usageOut: 5 }); return t; };
const offerOf = async (meter, tab) => meter.reserveFor(token(tab), BigInt(await slot()));
const reserveIxs = async (i, tabKey, reserved, msg, sig) => [
  sig ? ap.ed25519Sig(N[i].publicKey, sig, msg) : ap.ed25519(N[i], msg),
  await m.reserve(new BN(String(reserved))).accountsPartial({ config: K.config, notary: K.notary(N[i].publicKey), tab: tabKey, instructions: K.instructions }).instruction(),
];
const reserveOffer = (i, tabKey, o) => reserveIxs(i, tabKey, o.reserved, Buffer.from(o.reserve_msg, 'hex'), Buffer.from(o.reserve_sig, 'hex'));
const rawReserve = async (i, tabKey, reserved, gen = null) => { const t = await ap.fetch('tab', tabKey); return reserveIxs(i, tabKey, reserved, A.reserveMsg(PID, DOMAIN, tabKey, gen ?? Number(t.openedSlot), reserved)); };
const settleIxs = async (i, tabKey, view, holder = null) => [
  ap.ed25519Sig(N[i].publicKey, Buffer.from(view.settle_sig, 'hex'), Buffer.from(view.settle_msg, 'hex')),
  await m.settle(new BN(view.paid_calls), new BN(view.exempt_calls), new BN(view.tokens_in), new BN(view.tokens_out), [...Buffer.from(view.meter_root, 'hex')])
    .accountsPartial({ config: K.config, notary: K.notary(N[i].publicKey), tab: tabKey, witnessPool: K.pool(1), fidelity: K.pool(2), treasury: K.pool(3), instructions: K.instructions })
    .remainingAccounts(holder ? [{ pubkey: holder, isWritable: true, isSigner: false }] : []).instruction(),
];
const rawSettle = async (i, tabKey, paid) => {
  const t = await ap.fetch('tab', tabKey);
  const mr = H(`raw ${paid}`);
  const msg = A.settleMsg(PID, DOMAIN, tabKey, Number(t.openedSlot), paid, 0, paid, paid, mr);
  return [ap.ed25519(N[i], msg), await m.settle(new BN(paid), new BN(0), new BN(paid), new BN(paid), [...mr]).accountsPartial({ config: K.config, notary: K.notary(N[i].publicKey), tab: tabKey, witnessPool: K.pool(1), fidelity: K.pool(2), treasury: K.pool(3), instructions: K.instructions }).instruction()];
};
const settlerOf = (i, meter, extra = {}) => new Settler({
  chain: new Chain({ rpc: RPC, programId: PID.toBase58() }), notary: N[i].publicKey.toBase58(), gateway: 'http://gateway.invalid', payer: LogKeypair.fromSecretKey(ops.secretKey), everySlots: 1n,
  log: msg => console.log('    settler: ' + msg.slice(0, 110)), fetchImpl: async url => { const tab = url.split('/').pop(); return { ok: true, json: async () => ({ ...meter.view(tab), reserve: await meter.offerKnown(tab) }) }; }, ...extra,
});
const rcpt = (i, seq, index, o = {}) => A.encodeReceipt({ version: 1, notary: N[i].publicKey.toBuffer(), batch_seq: seq, leaf_index: index, provider_id: 1, endpoint_id: 1, model_requested: 'm', model_reported: 'm', request_commit: o.req ?? H(`r${seq}${index}`), response_commit: o.resp ?? H('b'), usage_in: 1, usage_out: 1, provider_request_id_hash: H('c'), tls_spki_hash: H('d'), after_blockhash: H('e'), after_slot: o.after ?? 1, t_start_ms: 1, t_end_ms: 2, tab: o.tab ? o.tab.toBuffer() : Buffer.alloc(32), flags: 2 });
const mkBatch = (i, seq, list) => { const receipts = list.map((o, k) => rcpt(i, seq, k, o)); const leaves = receipts.map(A.leafHash); return { i, seq, receipts, leaves, root: A.merkleRoot(leaves), size: list.length }; };
const postIxs = async b => { const s = (await slot()) - 1; return [ap.ed25519(N[b.i], A.headMsg(PID, DOMAIN, N[b.i].publicKey, b.seq, b.size, b.root, s, s)), await m.postBatch(new BN(b.seq), [...b.root], b.size, new BN(s), new BN(s)).accountsPartial({ payer: admin.publicKey, config: K.config, notary: K.notary(N[b.i].publicKey), batchLog: logs[b.i], instructions: K.instructions }).instruction()]; };
const post = async b => send(admin, await postIxs(b), 'post');
const proofOf = (b, k) => A.inclusionProof(k, b.leaves).map(p => [...p]);
const verifyAcc = i => ({ apostille: PID, config: K.config, notary: K.notary(N[i].publicKey), batchLog: logs[i], epoch: null });
const counters = async () => (await ap.fetch('config', K.config)).counters;

/* ---------------- A2-04 / A2-16: reservations ---------------- */
section('A2-04/A2-16: per-notary reservations');
{
  const o = await fresh(10);
  const t = await openTab(o, 0, 1_000_000); // 20 calls
  const M0 = meterOf(0, { reserveCalls: 12, reserveLowCalls: 4 }), M1 = meterOf(1, { reserveCalls: 12, reserveLowCalls: 4 });
  await refusedMeter(call(M0, t), 'tab_reserve', 'a fresh tab: no paid call before the notary holds a reservation (402 tab_reserve; round 2: both notaries admitted the whole deposit)');
  const o0 = await offerOf(M0, t), o1 = await offerOf(M1, t);
  ok(o0.needed && o1.needed && o0.added === '600000' && o1.added === '600000', 'race: both notaries sign a reservation of 12 calls (600,000) of the same 1,000,000 deposit');
  await send(ops, await reserveOffer(0, t.key, o0), 'reserve 0');
  await refused(send(ops, await reserveOffer(1, t.key, o1)), 'NoAllowance', 'the second reservation of the race is refused on chain (NoAllowance): only 400,000 is free');
  const o1b = await offerOf(M1, t);
  await send(ops, await reserveOffer(1, t.key, o1b), 'reserve 1');
  let a0 = 0, a1 = 0;
  for (let k = 0; k < 22; k++) { try { await call(M0, t); a0++; } catch {} try { await call(M1, t); a1++; } catch {} }
  ok(o1b.added === '400000' && a0 === 12 && a1 === 8, `each admits exactly its reservation: notary 0 ${a0} calls, notary 1 ${a1} calls = the 20-call deposit (round 2: 20 + 20)`);
  await refused(send(ops, await reserveOffer(0, t.key, o0)), 'NothingToSettle', 'replay of a landed cumulative reserve message: moves nothing');
  await refused(send(ops, await rawReserve(0, t.key, 599_999)), 'MeterBackwards', 'a lower cumulative reservation (rollback): MeterBackwards');
  await refused(send(ops, await reserveIxs(0, t.key, 650_000, A.reserveMsg(PID, DOMAIN, t.key, 1, 650_000))), 'WrongMessage', 'a reserve message of another tab generation: WrongMessage');
  await refused(send(ops, [ap.ed25519(N[1], A.reserveMsg(PID, DOMAIN, t.key, Number((await ap.fetch('tab', t.key)).openedSlot), 650_000)), (await reserveIxs(0, t.key, 650_000, Buffer.alloc(1)))[1]]), 'WrongSigner', 'a reservation for notary 0 signed by another notary: WrongSigner');
  await send(ops, await settleIxs(0, t.key, M0.view(t.key.toBase58())), 'settle 0');
  await send(ops, await settleIxs(1, t.key, M1.view(t.key.toBase58())), 'settle 1');
  const T = await ap.fetch('tab', t.key);
  ok(Number(T.settled) === 1_000_000 && Number(T.meters[0].paid) === 12 && Number(T.meters[1].paid) === 8, 'both settle in full: 20 sealed paid calls, 20 paid for (A2-04 fixed)');

  // the default step: 200 calls. A tab of 40 calls is taken whole by the first notary that serves it
  const t3 = await openTab(o, 1, 2_000_000);
  const M2 = meterOf(2), M3 = meterOf(3);
  const big = await offerOf(M2, t3);
  await send(ops, await reserveOffer(2, t3.key, big), 'reserve 2 (default step)');
  await call(M2, t3);
  await refusedMeter(call(M3, t3), 'tab_empty', `RESIDUAL A2-16: default step 200 calls: notary 2 reserved the whole 40-call deposit (${big.added}); notary 3 answers 402 tab_empty for this tab while notary 2 is active`);
  ok((await offerOf(M3, t3)).needed === false, 'and notary 3 has nothing to offer (free 0): a tab of <= 200 calls (0.01 SOL) works on one notary only');
  // free_meter vs reserve
  await send(admin, [await m.retireNotary().accountsPartial({ admin: admin.publicKey, config: K.config, notary: K.notary(N[2].publicKey), witnessPool: K.pool(1), treasury: K.pool(3) }).instruction()], 'retire 2');
  const freeIx = await m.freeMeter().accountsPartial({ config: K.config, notary: K.notary(N[2].publicKey), tab: t3.key }).instruction();
  await refused(send(ops, [freeIx]), 'NotaryState', 'free_meter inside the retired notary\'s settle window: refused (its reservation still backs its final settle)');
  await send(ops, await settleIxs(2, t3.key, M2.view(t3.key.toBase58())), 'final settle 2');
  await waitSlots(12);
  await send(ops, [freeIx], 'free 2');
  const o3 = await offerOf(M3, t3);
  await send(ops, await reserveOffer(3, t3.key, o3), 'reserve 3');
  await call(M3, t3);
  ok(o3.added === String(2_000_000 - 50_000), `after the window free_meter releases the retired notary's unspent reservation: notary 3 reserves ${o3.added} and serves the tab`);
  // a closing tab takes no reservation
  await send(o, [await m.requestClose().accountsPartial({ owner: o.publicKey, config: K.config, tab: t3.key }).instruction()], 'request close');
  await refused(send(ops, await rawReserve(3, t3.key, 2_000_000)), 'TabClosing', 'reserve on a closing tab: TabClosing');
  // the gateway reads the tab at `confirmed` (and keeps a fresh read for 400 ms): give it up to 3 s to see the close request
  let closing = null;
  for (let k = 0; k < 10 && closing !== 'tab_closing'; k++) { closing = await offerOf(M3, t3).then(() => 'offered', e => e.code); if (closing !== 'tab_closing') await sleep(300); }
  ok(closing === 'tab_closing', 'and the gateway offers none once it reads the close request (tab_closing)');
}

/* ---------------- A2-19 (new): lower the daily cap, then close ---------------- */
section('A2-19 NEW: the owner lowers daily_cap after the calls and closes the tab');
{
  const o = await fresh(10);
  const t = await openTab(o, 0, 10_000_000); // 200 calls, daily cap 1 SOL
  const M = meterOf(0);
  await send(ops, await reserveOffer(0, t.key, await offerOf(M, t)), 'reserve');
  for (let k = 0; k < 30; k++) await call(M, t);
  const T0 = await ap.fetch('tab', t.key);
  const before = await lam(o.publicKey);
  await send(o, [
    await m.setTab([...T0.sessionKeyHash], new BN(50_000)).accountsPartial({ owner: o.publicKey, config: K.config, tab: t.key }).instruction(),
    await m.requestClose().accountsPartial({ owner: o.publicKey, config: K.config, tab: t.key }).instruction(),
  ], 'set_tab(daily_cap = one call) + request_close');
  const out = await settlerOf(0, M).step([t.key.toBase58()]);
  const T1 = await ap.fetch('tab', t.key);
  ok(out[0]?.why === 'closing' && Number(T1.settled) === 50_000 && Number(T1.meters[0].paid) === 1, `the settler settles at once (closing) with the notary's meter of 30 paid calls: the lowered cap lets 1 call through (settled ${T1.settled})`);
  await refused(send(ops, await settleIxs(0, t.key, M.view(t.key.toBase58()))), 'NothingToSettle', 'a second settle in the close window: nothing more today');
  await waitSlots(6);
  await send(ops, [await m.closeTab().accountsPartial({ config: K.config, tab: t.key, owner: o.publicKey }).instruction()], 'close');
  const back = (await lam(o.publicKey)) - before;
  ok(back >= 10_000_000n - 50_000n, `close_tab returns the deposit less one call (+${back} lamports incl. rent): 29 sealed paid calls were never charged, although fully reserved`);
}

/* ---------------- A2-17: the settler and exempt calls ---------------- */
section('A2-17: the settler passes the Holder');
{
  const o = await fresh(10);
  const ata = await spl.getOrCreateAssociatedTokenAccount(conn, admin, mint, o.publicKey);
  await spl.mintTo(conn, admin, mint, ata.address, admin, 1_000_000_000_000n);
  const t = await openTab(o, 0, 2_000_000);
  await send(o, [await m.refreshExempt().accountsPartial({ payer: o.publicKey, config: K.config, tab: t.key, holder: K.holder(o.publicKey), tokenAccount: ata.address }).instruction()], 'refresh');
  const M = meterOf(1);
  const x = [await call(M, t), await call(M, t)];
  await refusedMeter(call(M, t), 'tab_reserve', 'two exempt calls need no reservation; the third (paid) call waits for one');
  const S = settlerOf(1, M);
  const c0 = await counters();
  await waitSlots(2);
  await S.step([t.key.toBase58()]);
  await call(M, t);
  await waitSlots(2);
  await S.step([t.key.toBase58()]);
  const T = await ap.fetch('tab', t.key), h = await ap.fetch('holder', K.holder(o.publicKey)), c1 = await counters();
  ok(x.every(y => y.exempt) && Number(c1.callsExempt) - Number(c0.callsExempt) === 2 && h.usedToday === 2 && Number(T.settled) === 50_000 && Number(T.meters[0].reserved) > 0, 'the settler sent the notary\'s reserve, then settled: 2 exempt calls counted on the owner\'s quota, 1 paid call charged (round 2: exempt dropped)');
}

/* ---------------- interface ---------------- */
section('stable interface: VerifyResult version 2, NotaryStatus version 1');
const claimer = await fresh(10);
const cTab = await openTab(claimer, 0, 1_000_000);
let B0, B1, bountyAt;
const SALT = H('published salt');
const Q = Buffer.from('{"body":{"messages":[{"content":"Does the claim hold? YES or NO","role":"user"}],"model":"m"},"v":1}');
const Q2 = Buffer.from('{"body":{"messages":[{"content":"Is the invoice paid? YES or NO","role":"user"}],"model":"m"},"v":1}');
const R_YES = Buffer.from('{"content":[{"text":"YES","type":"text"}],"v":1}'), R_NO = Buffer.from('{"content":[{"text":"NO","type":"text"}],"v":1}');
const reqC = r => A.sha256('APOSTILLE-REQ-1', SALT, r), respC = r => A.sha256('APOSTILLE-RESP-1', SALT, r);

/* ---------------- bounty ---------------- */
{
  const creator = await fresh(5), stranger = await fresh(2);
  const C = cons.PID;
  const bountyAddr = id => PublicKey.findProgramAddressSync([Buffer.from('bounty'), creator.publicKey.toBuffer(), new BN(id).toArrayLike(Buffer, 'le', 8)], C)[0];
  const stageAddr = (who, id) => PublicKey.findProgramAddressSync([Buffer.from('stage'), who.publicKey.toBuffer(), bountyAddr(id).toBuffer()], C)[0];
  const WINDOW = 10;
  const openB = async (id, q) => cons.m.openBounty(new BN(id), [...H('m')], 0, 0, [...reqC(q)], Buffer.from('YES'), false, new BN(WINDOW), new BN(SOL / 2)).accountsPartial({ creator: creator.publicKey, bounty: bountyAddr(id) }).instruction();
  await send(creator, [await openB(0, Q), await openB(1, Q2), await openB(2, Q)], 'bounties');
  bountyAt = Number((await cons.fetch('bounty', bountyAddr(1))).openedSlot);
  // notary 1: a dummy batch 0, then batch 1 holds the claimer's first answer to Q2: NO. Notary 0: batch 0 holds its only answer to Q
  // (YES) and its second answer to Q2 (YES), made after the NO in the same clock tick (same after_slot).
  await post(mkBatch(1, 0, [{}]));
  B1 = mkBatch(1, 1, [{ after: bountyAt, tab: cTab.key, req: reqC(Q2), resp: respC(R_NO) }]);
  await post(B1);
  B0 = mkBatch(0, 0, [{ after: bountyAt, tab: cTab.key, req: reqC(Q), resp: respC(R_YES) }, { after: bountyAt, tab: cTab.key, req: reqC(Q2), resp: respC(R_YES) }]);
  await post(B0);

  const v = await simulate([await m.verify(Buffer.from(B0.receipts[0]), proofOf(B0, 0), null).accountsPartial({ config: K.config, notary: K.notary(N[0].publicKey), batchLog: logs[0], epoch: null }).instruction()]);
  const raw = Buffer.from(v.returnData.data[0], 'base64');
  const ns = await simulate([await m.notaryStatus().accountsPartial({ notary: K.notary(N[2].publicKey) }).instruction()]);
  const nraw = Buffer.from(ns.returnData.data[0], 'base64');
  ok(raw.length === 401 && raw[0] === 2 && v.returnData.programId === PID.toBase58() && nraw.length === 79 && nraw[0] === 1 && ns.returnData.programId === PID.toBase58() && nraw.subarray(1, 33).equals(N[2].publicKey.toBuffer()) && nraw[36] === 2, 'verify: 401 B, version 2; notary_status: 79 B, version 1, the retired notary 2 reads status 2; both are the Apostille program\'s return data');
  await refused(send(admin, [await m.notaryStatus().accountsPartial({ notary: cTab.key }).instruction()]), 'AccountDiscriminatorMismatch', 'notary_status on an account that is not a Notary (a Tab of the same program): refused');
  await refused(send(stranger, [await cons.m.contest(Buffer.from(B0.receipts[0]), proofOf(B0, 0), null).accountsPartial({ bounty: bountyAddr(0), ...verifyAcc(0), apostille: C }).instruction()]), 'InvalidProgramId', 'bounty: another program in place of Apostille is refused before the CPI');

  section('A2-20 NEW: bounty: a contest with the claimer\'s own receipt blocks its submit');
  const stage = async (who, id, req, resp) => {
    const bytes = Buffer.concat([req, resp]);
    await send(who, [await cons.m.stageOpen(bytes.length, req.length).accountsPartial({ claimer: who.publicKey, bounty: bountyAddr(id), stage: stageAddr(who, id) }).instruction(), await cons.m.stageWrite(0, bytes).accountsPartial({ claimer: who.publicKey, stage: stageAddr(who, id) }).instruction()], 'stage');
  };
  const submitIx = async (id, b, k, i) => cons.m.submit(Buffer.from(b.receipts[k]), proofOf(b, k), null, [...SALT]).accountsPartial({ claimer: claimer.publicKey, tab: cTab.key, bounty: bountyAddr(id), stage: stageAddr(claimer, id), ...verifyAcc(i) }).instruction();
  const contestIx = async (id, b, k, i) => cons.m.contest(Buffer.from(b.receipts[k]), proofOf(b, k), null).accountsPartial({ bounty: bountyAddr(id), ...verifyAcc(i) }).instruction();
  const finishIx = async (id, payee) => cons.m.finish().accountsPartial({ bounty: bountyAddr(id), creator: creator.publicKey, payee }).instruction();
  // bounty 0: the claimer holds the first and only sealed answer, an exact YES from its own tab. Its receipt is public in the log
  // (receipts.bin carries request_commit); the claimer needs two transactions (stage, submit); a stranger needs one.
  await stage(claimer, 0, Q, R_YES);
  await send(stranger, [await contestIx(0, B0, 0, 0)], 'contest with the claimer\'s receipt');
  await refused(send(claimer, [await submitIx(0, B0, 0, 0)]), 'NotEarlier', 'the claimer\'s submit of the same (earliest, YES) receipt: NotEarlier');
  // bounty 1: two notaries
  await stage(claimer, 1, Q2, R_YES);
  await send(claimer, [await submitIx(1, B0, 1, 0)], 'submit the later YES (notary 0, seq 0)');
  await refused(send(stranger, [await contestIx(1, B1, 0, 1)]), 'NotEarlier', 'A2-21: the earlier NO sealed by notary 1 (its seq 1) cannot contest the later YES of notary 0 (its seq 0): same after_slot, per-notary seq decides');
  await refused(send(stranger, [await finishIx(2, creator.publicKey)]), 'WindowOpen', 'A2-21: a bounty nobody showed a receipt for cannot be finished (no cancel or expiry instruction exists): the escrow is locked until someone seals and shows a policy-meeting call');
  ok(!cons.idl.instructions.some(i => /cancel|withdraw|expire|reclaim/.test(i.name)), 'the bounty program has no cancel / expiry instruction');
  await waitSlots(WINDOW + 2);
  const c0 = await lam(creator.publicKey), k0 = await lam(claimer.publicKey);
  await send(stranger, [await finishIx(0, creator.publicKey)], 'finish 0');
  ok((await lam(creator.publicKey)) - c0 >= BigInt(SOL / 2), 'A2-20: bounty 0 pays the creator back: the first sealed answer, an exact YES opened by nobody else, never pays once anyone contests with it first');
  await send(stranger, [await finishIx(1, claimer.publicKey)], 'finish 1');
  ok((await lam(claimer.publicKey)) - k0 === BigInt(SOL / 2), 'A2-21: bounty 1 pays the resampled YES (0.5 SOL)');
  await refused(send(stranger, [await finishIx(1, claimer.publicKey)]), 'AccountNotInitialized', 'finish twice: the bounty is closed, no second payout');
}

/* ---------------- resolver ---------------- */
section('A2-22 NEW: resolver: only the caller can open an earlier answer');
{
  const RP = reso.PID;
  const creator = await fresh(5), caller = await fresh(5), honest = await fresh(5);
  const qid = new BN(7);
  const question = PublicKey.findProgramAddressSync([Buffer.from('question'), creator.publicKey.toBuffer(), qid.toArrayLike(Buffer, 'le', 8)], RP)[0];
  const revealOf = who => PublicKey.findProgramAddressSync([Buffer.from('reveal'), question.toBuffer(), who.publicKey.toBuffer()], RP)[0];
  const open = await slot();
  const WINDOW = 8;
  const rq = H('the question, canonical request');
  await send(creator, [await reso.m.createQuestion(qid, [...rq], [...H('m')], 0, 0, new BN(open), new BN(WINDOW), 'YES', 'NO').accountsPartial({ creator: creator.publicKey, question }).instruction()], 'question');
  const yes = Buffer.from('{"body":{"text":"YES"},"status":200,"v":1}'), no = Buffer.from('{"body":{"text":"NO"},"status":200,"v":1}');
  // the caller asks twice: the first sealed answer is NO (after_slot open + 1), the second YES (open + 2); both in notary 0's batch 1
  const b = mkBatch(0, 1, [{ after: open + 1, req: rq, resp: respC(no) }, { after: open + 2, req: rq, resp: respC(yes) }]);
  await waitSlots(3);
  await post(b);
  const submitIx = async (who, k) => reso.m.submit([...SALT], Buffer.from(b.receipts[k]), proofOf(b, k), null).accountsPartial({ submitter: who.publicKey, question, reveal: revealOf(who), ...verifyAcc(0) }).instruction();
  const stageIx = async (who, bytes) => [await reso.m.openReveal().accountsPartial({ submitter: who.publicKey, question, reveal: revealOf(who) }).instruction(), await reso.m.stage(0, bytes).accountsPartial({ submitter: who.publicKey, reveal: revealOf(who) }).instruction()];
  await send(caller, [...await stageIx(caller, yes), await submitIx(caller, 1)], 'the caller opens its second answer only', [], 600_000);
  // anyone sees the earlier receipt in the log (and verify accepts it), but opening it needs the response text only the caller has
  const chk = await simulate([await cons.m.check(Buffer.from(b.receipts[0]), proofOf(b, 0), null).accountsPartial(verifyAcc(0)).instruction()]);
  ok(chk.err === null, 'the earlier sealed answer (receipt 0) is on chain and verifies for anyone');
  await refused(send(honest, [...await stageIx(honest, Buffer.from('{"body":{"text":"NO."},"status":200,"v":1}')), await submitIx(honest, 0)], 'guess', [], 600_000), 'Commit', 'a third party cannot submit it: without the caller\'s exact response bytes the commit does not open (Commit); there is no plaintext-free contest as in the bounty');
  await waitSlots(WINDOW + 2);
  await send(honest, [await reso.m.finalize().accountsPartial({ question, apostille: PID, notary: K.notary(N[0].publicKey) }).instruction()], 'finalize');
  const q = await reso.fetch('question', question);
  ok((q.final ?? q.final_) && q.answer === 1, 'finalize: the answer is frozen as YES although the earliest sealed answer was NO: whoever calls picks among its samples');
  await refused(send(honest, [await reso.m.finalize().accountsPartial({ question, apostille: PID, notary: K.notary(N[1].publicKey) }).instruction()]), 'Closed', 'final is final');
}

/* ---------------- A2-18 / A2-11 ---------------- */
section('A2-18: budget-less batches are rate-limited; residuals; A2-11 reopened');
{
  const i = 3;
  const o = await fresh(10);
  const t = await openTab(o, 0, 5_000_000);
  await send(ops, await rawReserve(i, t.key, 5_000_000), 'reserve 3');
  const Mx = meterOf(i, { notaryIndex: null }); // as a deployed gateway: its index and status come from the chain
  await call(Mx, t);
  let seq = 0;
  await post(mkBatch(i, seq++, [{}]));
  await refused(post(mkBatch(i, seq, [{}])), 'FreeBatchTooSoon', 'a second batch with no witness budget right after the first: FreeBatchTooSoon (one per batch_slots / 2 = 8 slots) (round 2: 6 in 5 slots)');
  await refused(post(mkBatch(i, seq, Array(8).fill({}))), 'FreeBatchTooSoon', 'RESIDUAL: a full batch (max_leaves) with no budget is refused too: above max_leaves per batch_slots / 2 of exempt / x402 traffic the lag grows again (A2-01 shape, at 136 calls/s at launch values)');
  // a dust budget lifts the limit: one settled call (witness share 7,500 lamports) before each batch
  const s0 = await slot();
  for (let k = 1; k <= 3; k++) { await send(ops, await rawSettle(i, t.key, k), 'settle 1 call'); await post(mkBatch(i, seq++, [{}])); }
  const L = await ap.batchLog(logs[i]);
  const budgets = [1, 2, 3].map(q => L.cosign(q).budget);
  ok(budgets.every(x => x === 7_500n) && (await slot()) - s0 < 3 * 8, `RESIDUAL: 3 batches in ${(await slot()) - s0} slots (budget-less ones would need 24), each with a dust budget of 7,500 lamports (one settled call): no limit applies, a cosigner earns 7,500 / 7 = 1,071 lamports per 5,000-lamport cosign; the witness cosigns any budget > 0`);
  // A2-11 in the new rule: the admin's batch_slots sets the spacing of budget-less batches, a notary's max_merge_slots is snapshotted
  await setParams({ ...params, batchSlots: new BN(60) });
  const issue = await slot(), leaf = H('leaf of the next batch');
  await refused(post(mkBatch(i, seq, [{}])), 'FreeBatchTooSoon', 'under batch_slots 60 the next budget-less batch waits 30 slots; the notary promised within max_merge_slots = 12');
  await waitSlots(14);
  const anyone = await fresh(2);
  await send(anyone, [ap.ed25519(N[i], A.promiseMsg(PID, DOMAIN, N[i].publicKey, seq, 0, leaf, issue)), await m.proveLate(new BN(seq), 0, [...leaf], new BN(issue), null).accountsPartial({ prover: anyone.publicKey, recipient: anyone.publicKey, config: K.config, notary: K.notary(N[i].publicKey), batchLog: logs[i], fidelity: K.pool(2), instructions: K.instructions, epoch: null }).instruction()], 'prove_late');
  ok((await ap.fetch('notary', K.notary(N[i].publicKey))).status === 3, 'A2-11 REOPENED: the honest notary 3 is faulted: Params::check lets batch_slots / 2 exceed a notary\'s max_merge_slots (launch: batch_slots up to 216,000 against 600)');
  // A2-24: the gateway of the now-faulted notary
  let admitted = 0;
  for (let k = 0; k < 3; k++) { try { await call(Mx, t); admitted++; } catch {} }
  ok(admitted === 3, 'A2-24 NEW: the faulted notary\'s gateway still admits tab calls (its status is read once, when it first sees itself active): it keeps sealing receipts that can never verify or settle');
}

console.log(`\naudit2 chain (round 3): ${pass}/${total}`);
fs.writeFileSync(path.join(here, 'chain-result.txt'), `audit2 chain round 3 ${new Date().toISOString()}: ${pass}/${total}\n${results.join('\n')}\n`);
process.exit(pass === total ? 0 : 1);
