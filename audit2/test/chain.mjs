// Audit 2 (independent second audit): on-chain proofs on a local validator with the quick build (zsh audit2/test/chain.sh run).
// The gateway's own Meter (gateway/src/meter.mjs) reads the tabs from the chain (ChainTabSource) and signs the settle messages, so the
// money paths below are the real gateway half against the real program half.
//   A2-02  a holder moves its one exemption (permissionless refresh_exempt) to another tab: every unsettled paid call on the first tab
//          becomes unsettleable (NotExempt), and the owner closes the tab with its whole deposit back.
//   A2-03  the gateway admits exempt calls per day, the program checks the whole unsettled exempt count against ONE day's quota:
//          two days without a settle brick the meter (ExemptQuota) for good, paid calls included.
//   A2-04  two notaries each admit calls up to the whole deposit: the tab pays one notary, the other's calls are never paid.
//   A2-05  a tab holds meters for 4 notaries only: the 5th notary (a Grade A key is new at every boot) can never settle it; the gateway
//          admits its calls anyway.
//   A2-07  retire_notary does not revoke settle: a retired notary key keeps charging tabs (fabricated meters), and the witness share it
//          accrues is stranded (a retired notary posts no batch).
//   A2-09  signed messages carry no cluster binding (same program id on every cluster): a promise the same key signed on another cluster
//          faults the notary here at once (issue slot "in the future") and pays the bounty to anyone.
//   A2-11  set_params can raise batch_slots above a notary's snapshotted max_merge_slots: the notary cannot post in time and is faulted.
//   A2-13  wind-down: close_begin + close_notary pay a notary's bond back while a fault against it is provable; the proof then fails.
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';

const here = path.dirname(fileURLToPath(import.meta.url));
const R = path.resolve(here, '../..');
const require = createRequire(path.join(R, 'program/ops.mjs'));
const { web3, makeAp, makeSender, loadKey, sleep } = await import(path.join(R, 'program/ops.mjs'));
const A = await import(path.join(R, 'program/lib/bytes.mjs'));
const { Meter } = await import(path.join(R, 'gateway/src/meter.mjs'));
const { ChainTabSource } = await import(path.join(R, 'gateway/src/chain.mjs'));
const { tabMessage, privateKeyFromSeed, sign } = await import(path.join(R, 'gateway/src/receipt.mjs'));
const { b64u } = await import(path.join(R, 'gateway/src/b58.mjs'));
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
const waitSlots = async n => { const s0 = await slot(); while ((await slot()) < s0 + n) await sleep(200); };
const H = s => A.sha256(s);
const fresh = async (s = 20) => { const k = Keypair.generate(); await airdrop(k.publicKey, s); return k; };

const admin = loadKey(path.join(WORK, 'authority.json'));
await airdrop(admin.publicKey, 500);
const ap = makeAp(conn, admin.publicKey);
const { K, PID, m } = ap;
const senders = new Map();
const as = kp => { if (!senders.has(kp)) senders.set(kp, makeSender(conn, kp.publicKey, { local: true, signer: kp, quiet: true })); return senders.get(kp); };
const send = (kp, ixs, label, extra = [], units = 1_000_000) => as(kp)(ixs, label, { extra, units });
const errText = e => e.message + '\n' + (e.logs || []).join('\n');
const refused = async (p, needle, name) => { try { await p; ok(false, name, 'not refused'); return null; } catch (e) { const t = errText(e); ok(t.includes(needle), name, t.slice(0, 600)); return t; } };

/* ---------------- setup: config, test windows, root mint, six grade B notaries ---------------- */
section('setup');
await send(admin, [await m.initConfig().accountsPartial({ admin: admin.publicKey, config: K.config, witnessPool: K.pool(1), fidelity: K.pool(2), treasury: K.pool(3), programData: K.programData }).instruction()], 'init');
let cfg = await ap.fetch('config', K.config);
const DAY = 60;
const params = {
  ...cfg.params, closeDelay: new BN(5), maxMergeSlots: new BN(8), cosignWindow: new BN(15), epochBatches: 4, measurementDelay: new BN(3), notaryDelay: new BN(3),
  unbondSlots: new BN(3), witnessUnbond: new BN(3), vouchAge: new BN(0), maxLeaves: 8, batchSlots: new BN(1), bondTarget: new BN(SOL / 10),
  daySlots: new BN(DAY), exemptSlots: new BN(1_000), exemptQuota: 2,
};
await send(admin, [await m.setParams(params).accountsPartial({ admin: admin.publicKey, config: K.config }).instruction()], 'params');
cfg = await ap.fetch('config', K.config);
ok(Number(cfg.params.daySlots) === DAY && cfg.params.exemptQuota === 2 && Number(cfg.params.feePerCall) === 50_000, `test params: day ${DAY} slots, exempt quota 2/day, fee 50,000 (launch)`);
const mint = await spl.createMint(conn, admin, admin.publicKey, null, 6);
await send(admin, [await m.setRootMint().accountsPartial({ admin: admin.publicKey, config: K.config, mint }).instruction()], 'root mint');

const N = [], ops = await fresh(20), logs = [];
for (let i = 0; i < 6; i++) {
  const nk = Keypair.generate(), log = Keypair.generate();
  await send(admin, [await ap.createBatchLogIx(admin.publicKey, log.publicKey, 'quick'), await m.proposeNotary(nk.publicKey, 0, [...Buffer.alloc(32)], [...H('q' + i)], ops.publicKey).accountsPartial({ admin: admin.publicKey, config: K.config, notary: K.notary(nk.publicKey), batchLog: log.publicKey, measurement: null }).instruction()], 'propose ' + i, [log]);
  N.push(nk); logs.push(log.publicKey);
}
await waitSlots(4);
for (const nk of N) await send(admin, [await m.activateNotary().accountsPartial({ config: K.config, notary: K.notary(nk.publicKey), measurement: null }).instruction()], 'activate');
const NI = await Promise.all(N.map(nk => ap.fetch('notary', K.notary(nk.publicKey))));
ok(NI.every((x, i) => x.status === 1 && x.index === i), 'six grade B notaries active, indexes 0..5');

/* helpers: tabs, tokens, the gateway meter of a notary, settle from the meter's signed view */
const openTab = async (o, id, dep, cap = SOL) => {
  const session = Keypair.generate();
  await send(o, [await m.openTab(new BN(id), new BN(dep), [...A.sha256(session.publicKey.toBuffer())], new BN(cap), 0).accountsPartial({ owner: o.publicKey, config: K.config, tab: K.tab(o.publicKey, id) }).instruction()], 'open tab');
  return { owner: o, id, key: K.tab(o.publicKey, id), session };
};
const token = tab => {
  const priv = privateKeyFromSeed(tab.session.secretKey.subarray(0, 32));
  const exp = 10_000_000n, eb = Buffer.alloc(8); eb.writeBigUInt64LE(exp);
  const sig = sign(priv, tabMessage(PID.toBuffer(), tab.key.toBuffer(), tab.session.publicKey.toBuffer(), exp));
  return b64u(Buffer.concat([tab.key.toBuffer(), tab.session.publicKey.toBuffer(), eb, sig]));
};
const meterOf = (i, extra = {}) => {
  const priv = privateKeyFromSeed(N[i].secretKey.subarray(0, 32));
  const notary = { pub: N[i].publicKey.toBuffer(), programId: PID.toBuffer(), grade: 'B', sign: msg => sign(priv, msg) };
  return new Meter({ dir: fs.mkdtempSync(path.join(os.tmpdir(), 'audit2-meter-')), tabs: new ChainTabSource({ rpc: RPC, programId: PID.toBuffer(), ttlMs: 0 }), notary, notaryIndex: i, configFee: 50_000n, exemptQuota: 2, daySlots: BigInt(DAY), ...extra });
};
/** one sealed call through the gateway's meter: authorize (before the upstream call) then charge (after the seal) */
const call = async (meter, tab) => { const t = await meter.authorize(token(tab), BigInt(await slot())); meter.charge(t, crypto.randomBytes(32), { usageIn: 10, usageOut: 5 }); return t; };
const settleIxs = async (i, tabKey, view, holder = null) => [
  ap.ed25519Sig(N[i].publicKey, Buffer.from(view.settle_sig, 'hex'), Buffer.from(view.settle_msg, 'hex')),
  await m.settle(new BN(view.paid_calls), new BN(view.exempt_calls), new BN(view.tokens_in), new BN(view.tokens_out), [...Buffer.from(view.meter_root, 'hex')])
    .accountsPartial({ config: K.config, notary: K.notary(N[i].publicKey), tab: tabKey, witnessPool: K.pool(1), fidelity: K.pool(2), treasury: K.pool(3), instructions: K.instructions })
    .remainingAccounts(holder ? [{ pubkey: holder, isWritable: true, isSigner: false }] : []).instruction(),
];
/** a meter message the notary key signs directly (what a leaked / retired key can sign) */
const rawSettle = async (i, tabKey, paid, exempt = 0) => {
  const t = await ap.fetch('tab', tabKey);
  const mr = H(`fabricated ${paid}`);
  const tok = 1_000_000;
  const msg = A.settleMsg(PID, tabKey, Number(t.openedSlot), paid, exempt, tok, tok, mr);
  return [ap.ed25519(N[i], msg), await m.settle(new BN(paid), new BN(exempt), new BN(tok), new BN(tok), [...mr]).accountsPartial({ config: K.config, notary: K.notary(N[i].publicKey), tab: tabKey, witnessPool: K.pool(1), fidelity: K.pool(2), treasury: K.pool(3), instructions: K.instructions }).instruction()];
};
const holderSetup = async o => {
  const ata = await spl.getOrCreateAssociatedTokenAccount(conn, admin, mint, o.publicKey);
  await spl.mintTo(conn, admin, mint, ata.address, admin, 1_000_000_000_000n); // 1,000,000 whole tokens (6 decimals)
  return ata.address;
};
const refreshIx = async (o, tabKey, ata, payer = o) => m.refreshExempt().accountsPartial({ payer: payer.publicKey, config: K.config, tab: tabKey, holder: K.holder(o.publicKey), tokenAccount: ata }).instruction();

/* ---------------- A2-02 ---------------- */
section('A2-02: a holder moves its exemption away and every unsettled paid call of the tab is unsettleable');
{
  const o = await fresh(10);
  const ata = await holderSetup(o);
  const tA = await openTab(o, 0, 2_000_000), tB = await openTab(o, 1, 1_000_000);
  await send(o, [await refreshIx(o, tA.key, ata)], 'refresh A');
  const M = meterOf(0);
  const tickets = [];
  for (let k = 0; k < 12; k++) tickets.push(await call(M, tA));
  const v = M.view(tA.key.toBase58());
  ok(tickets.filter(t => t.exempt).length === 2 && v.paid_calls === '10' && v.exempt_calls === '2', `the gateway served 12 sealed calls on tab A: 2 holder-exempt, 10 paid (meter: paid ${v.paid_calls}, exempt ${v.exempt_calls})`);
  // the owner (or anyone: refresh_exempt is permissionless) points the owner's one Holder at tab B
  const stranger = await fresh(2);
  await send(stranger, [await refreshIx(o, tB.key, ata, stranger)], 'refresh B by a stranger');
  ok((await ap.fetch('holder', K.holder(o.publicKey))).tab.equals(tB.key), 'refresh_exempt by a third party moved the holder to tab B');
  await refused(send(ops, await settleIxs(0, tA.key, v, K.holder(o.publicKey))), 'NotExempt', 'settle of tab A with the holder: NotExempt (the 10 paid calls ride in the same message)');
  await refused(send(ops, await settleIxs(0, tA.key, v, null)), 'NotExempt', 'settle of tab A without the holder: NotExempt');
  // the meter is cumulative: every later signed meter of this tab carries exempt >= 2, so it never settles again
  for (let k = 0; k < 3; k++) await call(M, tA).catch(() => {});
  const v2 = M.view(tA.key.toBase58());
  await refused(send(ops, await settleIxs(0, tA.key, v2, K.holder(o.publicKey))), 'NotExempt', `a later meter (paid ${v2.paid_calls}) is refused the same way: the notary's meter of tab A is bricked`);
  const before = await lam(o.publicKey);
  await send(o, [await m.requestClose().accountsPartial({ owner: o.publicKey, config: K.config, tab: tA.key }).instruction()], 'request close');
  await waitSlots(6);
  const T = await ap.fetch('tab', tA.key);
  await send(stranger, [await m.closeTab().accountsPartial({ config: K.config, tab: tA.key, owner: o.publicKey }).instruction()], 'close');
  const back = (await lam(o.publicKey)) - before;
  ok(Number(T.settled) === 0 && back >= 2_000_000n, `close_tab: settled 0, the owner gets the whole deposit back (+${back} lamports incl. rent, fee of request_close paid) after ${Number(v2.paid_calls)} paid sealed calls`);
}

/* ---------------- A2-03 ---------------- */
section('A2-03: exempt calls admitted per day accumulate past one day\'s quota and brick the meter');
{
  const o = await fresh(10);
  const ata = await holderSetup(o);
  const t = await openTab(o, 0, 2_000_000);
  await send(o, [await refreshIx(o, t.key, ata)], 'refresh');
  const M = meterOf(1);
  // wait for a fresh day so both calls land in it
  const dayOf = s => Math.floor(s / DAY);
  { const d = dayOf(await slot()); while (dayOf(await slot()) === d) await sleep(200); }
  const d1 = [await call(M, t), await call(M, t)];
  { const d = dayOf(await slot()); while (dayOf(await slot()) === d) await sleep(200); }
  const d2 = [await call(M, t), await call(M, t), await call(M, t), await call(M, t), await call(M, t)];
  const v = M.view(t.key.toBase58());
  ok(d1.every(x => x.exempt) && d2.filter(x => x.exempt).length === 2 && v.exempt_calls === '4' && v.paid_calls === '3', `day 1: 2 exempt; day 2: 2 exempt + 3 paid, all admitted (meter exempt ${v.exempt_calls}, quota 2/day)`);
  await refused(send(ops, await settleIxs(1, t.key, v, K.holder(o.publicKey))), 'ExemptQuota', 'settle: ExemptQuota (4 unsettled exempt calls checked against one day\'s 2)');
  { const d = dayOf(await slot()); while (dayOf(await slot()) === d) await sleep(200); }
  await refused(send(ops, await settleIxs(1, t.key, v, K.holder(o.publicKey))), 'ExemptQuota', 'a day later: still ExemptQuota, for ever (the meter is cumulative); the 3 paid calls are never collected');
}

/* ---------------- A2-04 ---------------- */
section('A2-04: two notaries each admit calls up to the whole deposit');
{
  const o = await fresh(10);
  const t = await openTab(o, 0, 1_000_000); // 20 calls at 50,000
  const M2 = meterOf(2), M3 = meterOf(3);
  let a2 = 0, a3 = 0;
  for (let k = 0; k < 21; k++) { try { await call(M2, t); a2++; } catch {} try { await call(M3, t); a3++; } catch {} }
  ok(a2 === 20 && a3 === 20, `notary 2 admitted ${a2} paid calls, notary 3 admitted ${a3}, on a deposit worth 20`);
  await send(ops, await settleIxs(2, t.key, M2.view(t.key.toBase58())), 'settle 2');
  const n3 = await lam(K.notary(N[3].publicKey));
  await send(ops, await settleIxs(3, t.key, M3.view(t.key.toBase58())), 'settle 3 (only its token counts move)');
  const T = await ap.fetch('tab', t.key);
  ok((await lam(K.notary(N[3].publicKey))) === n3 && Number(T.meters[1].paid) === 0, 'notary 3\'s settle moves 0 lamports: its 20 calls stay unsettled for good (the deposit is gone)');
  ok(Number(T.settled) === 1_000_000, `40 sealed paid calls, ${Number(T.settled) / 50_000} paid for`);
}

/* ---------------- A2-05 ---------------- */
section('A2-05: the 5th notary to serve a tab can never settle it');
let tE;
{
  const o = await fresh(10);
  tE = await openTab(o, 0, SOL / 10);
  for (let i = 0; i < 4; i++) await send(ops, await settleIxs(i, tE.key, (await (async () => { const M = meterOf(i); await call(M, tE); return M.view(tE.key.toBase58()); })())), 'settle ' + i);
  const M4 = meterOf(4);
  let admitted = 0;
  for (let k = 0; k < 5; k++) { await call(M4, tE); admitted++; }
  ok(admitted === 5, 'the gateway of notary 4 admits paid calls on the tab (it does not know the tab\'s meters are full)');
  await refused(send(ops, await settleIxs(4, tE.key, M4.view(tE.key.toBase58()))), 'MeterFull', 'settle by notary 4: MeterFull (4 meters, none ever freed), for the life of the tab');
}

/* ---------------- A2-07 ---------------- */
section('A2-07: a retired notary key keeps settling');
{
  await send(admin, [await m.retireNotary().accountsPartial({ admin: admin.publicKey, config: K.config, notary: K.notary(N[1].publicKey) }).instruction()], 'retire 1');
  await waitSlots(20);
  const T0 = await ap.fetch('tab', tE.key), prior = Number(T0.meters.find(x => x.notary === 2).paid), acc0 = (await ap.fetch('notary', K.notary(N[1].publicKey))).witnessAccrued;
  await send(ops, await rawSettle(1, tE.key, 1000), 'fabricated settle by the retired key');
  const T1 = await ap.fetch('tab', tE.key), n1 = await ap.fetch('notary', K.notary(N[1].publicKey));
  ok(n1.status === 2 && Number(T1.settled) - Number(T0.settled) === (1000 - prior) * 50_000, `retired notary 1 charged the tab ${Number(T1.settled) - Number(T0.settled)} lamports (${1000 - prior} calls it never served) 20 slots after retirement`);
  ok(Number(n1.witnessAccrued) > Number(acc0), `its witness share (${n1.witnessAccrued}) accrues to a notary that can no longer post a batch: no witness is ever paid it`);
  const r = A.encodeReceipt({ version: 1, notary: N[1].publicKey.toBuffer(), batch_seq: 0, leaf_index: 0, provider_id: 1, endpoint_id: 1, model_requested: 'm', model_reported: 'm', request_commit: H('a'), response_commit: H('b'), usage_in: 1, usage_out: 1, provider_request_id_hash: H('c'), tls_spki_hash: H('d'), after_blockhash: H('e'), after_slot: 1, t_start_ms: 1, t_end_ms: 2, tab: Buffer.alloc(32), flags: 2 });
  const root = A.leafHash(r), s = (await slot()) - 1;
  await refused(send(admin, [ap.ed25519(N[1], A.headMsg(PID, N[1].publicKey, 0, 1, root, s, s)), await m.postBatch(new BN(0), [...root], 1, new BN(s), new BN(s)).accountsPartial({ payer: admin.publicKey, config: K.config, notary: K.notary(N[1].publicKey), batchLog: logs[1], instructions: K.instructions }).instruction()]), 'NotaryState', 'post_batch by the retired notary: NotaryState (its accrued witness share has no batch to go to)');
}

/* ---------------- A2-09 ---------------- */
section('A2-09: a promise the same key signed on another cluster faults the notary here');
{
  // bond notary 5 like any working notary: settle a tab
  const o = await fresh(10);
  const t = await openTab(o, 0, SOL / 10);
  const M = meterOf(5);
  for (let k = 0; k < 40; k++) await call(M, t);
  await send(ops, await settleIxs(5, t.key, M.view(t.key.toBase58())), 'settle 5');
  const bond = BigInt((await ap.fetch('notary', K.notary(N[5].publicKey))).bond.toString());
  // the promise message binds program id, notary, seq, index, leaf, issue slot: nothing names the cluster. The program id is the same on
  // every cluster (CONTRACT: "local and planned mainnet"). A promise from a cluster whose slots run ahead (devnet vs mainnet, a long-
  // running local lab) is byte-for-byte a promise here, with an issue slot in this chain's future.
  const foreignSlot = (await slot()) + 100_000_000;
  const msg = A.promiseMsg(PID, N[5].publicKey, 0, 0, H('a leaf sealed on devnet'), foreignSlot);
  const anyone = await fresh(2), rec = Keypair.generate().publicKey;
  await send(anyone, [ap.ed25519(N[5], msg), await m.proveLate(new BN(0), 0, [...H('a leaf sealed on devnet')], new BN(foreignSlot), null).accountsPartial({ prover: anyone.publicKey, recipient: rec, config: K.config, notary: K.notary(N[5].publicKey), batchLog: logs[5], fidelity: K.pool(2), instructions: K.instructions, epoch: null }).instruction()], 'prove_late with a foreign promise');
  const n5 = await ap.fetch('notary', K.notary(N[5].publicKey));
  ok(n5.status === 3 && n5.faultKind === 2 && Number(n5.bond) === 0, `notary 5 faulted by a promise from another cluster; its bond ${bond} forfeited`);
  ok((await lam(rec)) > 0n, `the bounty (${await lam(rec)} lamports) went to an arbitrary recipient`);
}

/* ---------------- A2-11 ---------------- */
section('A2-11: set_params batch_slots above a notary\'s max_merge_slots forces its promises late');
{
  const i = 4;
  const r = A.encodeReceipt({ version: 1, notary: N[i].publicKey.toBuffer(), batch_seq: 0, leaf_index: 0, provider_id: 1, endpoint_id: 1, model_requested: 'm', model_reported: 'm', request_commit: H('a'), response_commit: H('b'), usage_in: 1, usage_out: 1, provider_request_id_hash: H('c'), tls_spki_hash: H('d'), after_blockhash: H('e'), after_slot: 1, t_start_ms: 1, t_end_ms: 2, tab: Buffer.alloc(32), flags: 2 });
  const root = A.leafHash(r);
  const postIxs = async (seq, rt, s) => [ap.ed25519(N[i], A.headMsg(PID, N[i].publicKey, seq, 1, rt, s, s)), await m.postBatch(new BN(seq), [...rt], 1, new BN(s), new BN(s)).accountsPartial({ payer: admin.publicKey, config: K.config, notary: K.notary(N[i].publicKey), batchLog: logs[i], instructions: K.instructions }).instruction()];
  let s = (await slot()) - 1;
  await send(admin, await postIxs(0, root, s), 'post 0');
  await send(admin, [await m.setParams({ ...params, batchSlots: new BN(50) }).accountsPartial({ admin: admin.publicKey, config: K.config }).instruction()], 'batch_slots 50');
  const issue = await slot();
  const leaf1 = H('leaf of batch 1');
  await waitSlots(2);
  s = (await slot()) - 1;
  await refused(send(admin, await postIxs(1, leaf1, s)), 'TooSoon', 'post_batch of the next (non-full) batch: TooSoon for 50 slots, while the notary promised within max_merge_slots = 8');
  await waitSlots(10);
  const anyone = await fresh(2);
  await send(anyone, [ap.ed25519(N[i], A.promiseMsg(PID, N[i].publicKey, 1, 0, leaf1, issue)), await m.proveLate(new BN(1), 0, [...leaf1], new BN(issue), null).accountsPartial({ prover: anyone.publicKey, recipient: anyone.publicKey, config: K.config, notary: K.notary(N[i].publicKey), batchLog: logs[i], fidelity: K.pool(2), instructions: K.instructions, epoch: null }).instruction()], 'prove_late');
  ok((await ap.fetch('notary', K.notary(N[i].publicKey))).status === 3, 'the honest notary 4 is faulted: it could not post in time under the admin\'s batch_slots');
  await send(admin, [await m.setParams(params).accountsPartial({ admin: admin.publicKey, config: K.config }).instruction()], 'restore');
}

/* ---------------- A2-13 ---------------- */
section('A2-13: wind-down pays the bond back while a fault is provable');
{
  const i = 2; // notary 2 holds a bond from A2-04
  const nb = await ap.fetch('notary', K.notary(N[i].publicKey));
  const bond = BigInt(nb.bond.toString()) + BigInt(nb.opsEarned.toString());
  const issue = await slot(), leaf = H('promised, never posted');
  await waitSlots(10); // max_merge_slots 8: the promise is provably late from here
  const proof = async who => [ap.ed25519(N[i], A.promiseMsg(PID, N[i].publicKey, 0, 0, leaf, issue)), await m.proveLate(new BN(0), 0, [...leaf], new BN(issue), null).accountsPartial({ prover: who.publicKey, recipient: who.publicKey, config: K.config, notary: K.notary(N[i].publicKey), batchLog: logs[i], fidelity: K.pool(2), instructions: K.instructions, epoch: null }).instruction()];
  const prover = await fresh(2);
  // simulate the proof first: it is valid now
  const { blockhash } = await conn.getLatestBlockhash('confirmed');
  const tx = new web3.VersionedTransaction(new web3.TransactionMessage({ payerKey: prover.publicKey, recentBlockhash: blockhash, instructions: await proof(prover) }).compileToV0Message());
  tx.sign([prover]);
  const sim = await conn.simulateTransaction(tx, { sigVerify: false });
  ok(sim.value.err === null, 'the late promise of notary 2 is provable (simulation passes)');
  const o0 = await lam(ops.publicKey);
  await send(admin, [await m.closeBegin().accountsPartial({ admin: admin.publicKey, config: K.config }).instruction()], 'close_begin');
  await send(admin, [await m.closeNotary().accountsPartial({ admin: admin.publicKey, config: K.config, notary: K.notary(N[i].publicKey), opsPayer: ops.publicKey, batchLog: logs[i], payer: admin.publicKey }).instruction()], 'close_notary');
  ok((await lam(ops.publicKey)) - o0 === bond, `close_notary paid the notary's bond + ops earnings (${bond}) to its ops payer`);
  await refused(send(prover, await proof(prover)), 'AccountNotInitialized', 'the proof of the earlier fault is now impossible (the notary account is gone): the Fund paid nothing');
}

console.log(`\naudit2 chain: ${pass}/${total}`);
fs.writeFileSync(path.join(here, 'chain-result.txt'), `audit2 chain ${new Date().toISOString()}: ${pass}/${total}\n${results.join('\n')}\n`);
process.exit(pass === total ? 0 : 1);
