// Audit 2 (independent second audit), round 2: on-chain regression proofs on a local validator with the quick build of HEAD
// (program c9fa9d5, gateway 8f14951, log settler), run by `zsh audit2/test/chain.sh run`. The gateway's own Meter (gateway/src/meter.mjs)
// reads the tabs from the chain (ChainTabSource) and signs the settle messages; the log's Settler submits them where it applies.
// Each section replays its round-1 attack and asserts the fixed behaviour (or names what is left):
//   A2-02  re-pointing the Holder: only the owner can; then the tab's exempt calls are dropped and its paid calls still settle.
//   A2-03  exempt calls of two days: clamped to today's quota, paid calls settle.
//   A2-04  one notary per tab at the gateway: refused once another notary's meter is on chain; RESIDUAL before the first settle.
//   A2-05  free_meter frees a retired / faulted notary's slot; the gateway refuses a tab metered by another notary.
//   A2-07  a retired notary settles only within retire_settle_slots; its witness share goes to the treasury.
//   A2-09  a promise signed for another cluster's domain is refused (WrongMessage).
//   A2-11  batch_slots no longer gates post_batch: no forced fault.
//   A2-13  wind-down vs a provable fault: unchanged, disclosed.
//   R2-01  regression check for AP-26 without on-chain spacing: rapid batches split the same witness budget (no extra pool draw).
//   R2-02  the shipped Settler sends no Holder account: every exempt call it settles is dropped (counters, on-chain quota).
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
const refusedMeter = async (p, code, name) => { try { await p; ok(false, name, 'admitted'); } catch (e) { ok(e.code === code, name, `${e.code} ${e.message}`); } };

/* ---------------- setup ---------------- */
section('setup');
const DOMAIN = Buffer.from(bs58.decode(await conn.getGenesisHash()));
await send(admin, [await m.initConfig([...DOMAIN]).accountsPartial({ admin: admin.publicKey, config: K.config, witnessPool: K.pool(1), fidelity: K.pool(2), treasury: K.pool(3), programData: K.programData }).instruction()], 'init');
let cfg = await ap.fetch('config', K.config);
ok(Buffer.from(cfg.domain).equals(DOMAIN), 'init_config(domain): Config.domain = this cluster\'s genesis hash');
const DAY = 60;
const params = {
  ...cfg.params, closeDelay: new BN(5), maxMergeSlots: new BN(8), cosignWindow: new BN(15), epochBatches: 4, measurementDelay: new BN(3), notaryDelay: new BN(3),
  unbondSlots: new BN(3), witnessUnbond: new BN(3), vouchAge: new BN(0), maxLeaves: 8, batchSlots: new BN(1), bondTarget: new BN(SOL / 10),
  daySlots: new BN(DAY), exemptSlots: new BN(1_000), exemptQuota: 2, retireSettleSlots: new BN(6),
};
await send(admin, [await m.setParams(params).accountsPartial({ admin: admin.publicKey, config: K.config }).instruction()], 'params');
cfg = await ap.fetch('config', K.config);
ok(Number(cfg.params.daySlots) === DAY && cfg.params.exemptQuota === 2 && Number(cfg.params.retireSettleSlots) === 6, `test params: day ${DAY} slots, exempt quota 2/day, retire_settle_slots 6`);
const mint = await spl.createMint(conn, admin, admin.publicKey, null, 6);
await send(admin, [await m.setRootMint().accountsPartial({ admin: admin.publicKey, config: K.config, mint }).instruction()], 'root mint');

const N = [], ops = await fresh(20), logs = [];
for (let i = 0; i < 8; i++) {
  const nk = Keypair.generate(), log = Keypair.generate();
  await send(admin, [await ap.createBatchLogIx(admin.publicKey, log.publicKey, 'quick'), await m.proposeNotary(nk.publicKey, 0, [...Buffer.alloc(32)], [...H('q' + i)], ops.publicKey).accountsPartial({ admin: admin.publicKey, config: K.config, notary: K.notary(nk.publicKey), batchLog: log.publicKey, measurement: null }).instruction()], 'propose ' + i, [log]);
  N.push(nk); logs.push(log.publicKey);
}
await waitSlots(4);
for (const nk of N) await send(admin, [await m.activateNotary().accountsPartial({ config: K.config, notary: K.notary(nk.publicKey), measurement: null }).instruction()], 'activate');
ok((await Promise.all(N.map(nk => ap.fetch('notary', K.notary(nk.publicKey))))).every((x, i) => x.status === 1 && x.index === i), 'eight grade B notaries active, indexes 0..7');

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
const meterOf = i => {
  const priv = privateKeyFromSeed(N[i].secretKey.subarray(0, 32));
  const notary = { pub: N[i].publicKey.toBuffer(), programId: PID.toBuffer(), domain: DOMAIN, grade: 'B', sign: msg => sign(priv, msg) };
  return new Meter({ dir: fs.mkdtempSync(path.join(os.tmpdir(), 'audit2-meter-')), tabs: new ChainTabSource({ rpc: RPC, programId: PID.toBuffer(), ttlMs: 0 }), notary, notaryIndex: i, configFee: 50_000n, exemptQuota: 2, daySlots: BigInt(DAY) });
};
const call = async (meter, tab) => { const t = await meter.authorize(token(tab), BigInt(await slot())); meter.charge(t, crypto.randomBytes(32), { usageIn: 10, usageOut: 5 }); return t; };
const settleIxs = async (i, tabKey, view, holder = null) => [
  ap.ed25519Sig(N[i].publicKey, Buffer.from(view.settle_sig, 'hex'), Buffer.from(view.settle_msg, 'hex')),
  await m.settle(new BN(view.paid_calls), new BN(view.exempt_calls), new BN(view.tokens_in), new BN(view.tokens_out), [...Buffer.from(view.meter_root, 'hex')])
    .accountsPartial({ config: K.config, notary: K.notary(N[i].publicKey), tab: tabKey, witnessPool: K.pool(1), fidelity: K.pool(2), treasury: K.pool(3), instructions: K.instructions })
    .remainingAccounts(holder ? [{ pubkey: holder, isWritable: true, isSigner: false }] : []).instruction(),
];
const rawSettle = async (i, tabKey, paid, tok = 1_000_000) => {
  const t = await ap.fetch('tab', tabKey);
  const mr = H(`fabricated ${paid}`);
  const msg = A.settleMsg(PID, DOMAIN, tabKey, Number(t.openedSlot), paid, 0, tok, tok, mr);
  return [ap.ed25519(N[i], msg), await m.settle(new BN(paid), new BN(0), new BN(tok), new BN(tok), [...mr]).accountsPartial({ config: K.config, notary: K.notary(N[i].publicKey), tab: tabKey, witnessPool: K.pool(1), fidelity: K.pool(2), treasury: K.pool(3), instructions: K.instructions }).instruction()];
};
const holderSetup = async o => {
  const ata = await spl.getOrCreateAssociatedTokenAccount(conn, admin, mint, o.publicKey);
  await spl.mintTo(conn, admin, mint, ata.address, admin, 1_000_000_000_000n);
  return ata.address;
};
const refreshIx = async (o, tabKey, ata, payer = o) => m.refreshExempt().accountsPartial({ payer: payer.publicKey, config: K.config, tab: tabKey, holder: K.holder(o.publicKey), tokenAccount: ata }).instruction();
const retireIx = async i => m.retireNotary().accountsPartial({ admin: admin.publicKey, config: K.config, notary: K.notary(N[i].publicKey), witnessPool: K.pool(1), treasury: K.pool(3) }).instruction();
const rcpt = (i, seq) => A.encodeReceipt({ version: 1, notary: N[i].publicKey.toBuffer(), batch_seq: seq, leaf_index: 0, provider_id: 1, endpoint_id: 1, model_requested: 'm', model_reported: 'm', request_commit: H('a' + seq), response_commit: H('b'), usage_in: 1, usage_out: 1, provider_request_id_hash: H('c'), tls_spki_hash: H('d'), after_blockhash: H('e'), after_slot: 1, t_start_ms: 1, t_end_ms: 2, tab: Buffer.alloc(32), flags: 2 });
const postIxs = async (i, seq, rt, s) => [ap.ed25519(N[i], A.headMsg(PID, DOMAIN, N[i].publicKey, seq, 1, rt, s, s)), await m.postBatch(new BN(seq), [...rt], 1, new BN(s), new BN(s)).accountsPartial({ payer: admin.publicKey, config: K.config, notary: K.notary(N[i].publicKey), batchLog: logs[i], instructions: K.instructions }).instruction()];
const counters = async () => (await ap.fetch('config', K.config)).counters;

/* ---------------- A2-02 ---------------- */
section('A2-02: re-pointing the Holder no longer bricks the meter');
{
  const o = await fresh(10);
  const ata = await holderSetup(o);
  const tA = await openTab(o, 0, 2_000_000), tB = await openTab(o, 1, 1_000_000);
  await send(o, [await refreshIx(o, tA.key, ata)], 'refresh A');
  const M = meterOf(0);
  const tickets = [];
  for (let k = 0; k < 12; k++) tickets.push(await call(M, tA));
  const v = M.view(tA.key.toBase58());
  ok(v.paid_calls === '10' && v.exempt_calls === '2', `round-1 scenario: 12 sealed calls on tab A, 2 exempt + 10 paid`);
  const stranger = await fresh(2);
  await refused(send(stranger, [await refreshIx(o, tB.key, ata, stranger)], 'refresh B by a stranger'), 'NotTabOwner', 'refresh_exempt by a third party: NotTabOwner (round 1: allowed)');
  await send(o, [await refreshIx(o, tB.key, ata)], 'the owner re-points B');
  const c0 = await counters();
  await send(ops, await settleIxs(0, tA.key, v, K.holder(o.publicKey)), 'settle A');
  const T = await ap.fetch('tab', tA.key), c1 = await counters();
  ok(Number(T.settled) === 10 * 50_000 && Number(c1.callsExempt) === Number(c0.callsExempt), `settle of tab A goes through: the 10 paid calls charged (${T.settled}), the 2 exempt calls dropped (round 1: NotExempt for ever)`);
}

/* ---------------- A2-03 ---------------- */
section('A2-03: two days of exempt calls are clamped, paid calls settle');
{
  const o = await fresh(10);
  const ata = await holderSetup(o);
  const t = await openTab(o, 0, 2_000_000);
  await send(o, [await refreshIx(o, t.key, ata)], 'refresh');
  const M = meterOf(1);
  const dayOf = s => Math.floor(s / DAY);
  { const d = dayOf(await slot()); while (dayOf(await slot()) === d) await sleep(200); }
  await call(M, t); await call(M, t);
  { const d = dayOf(await slot()); while (dayOf(await slot()) === d) await sleep(200); }
  for (let k = 0; k < 5; k++) await call(M, t);
  const v = M.view(t.key.toBase58());
  ok(v.exempt_calls === '4' && v.paid_calls === '3', 'round-1 scenario: day 1 2 exempt, day 2 2 exempt + 3 paid');
  const c0 = await counters();
  await send(ops, await settleIxs(1, t.key, v, K.holder(o.publicKey)), 'settle');
  const T = await ap.fetch('tab', t.key), h = await ap.fetch('holder', K.holder(o.publicKey)), c1 = await counters();
  ok(Number(T.settled) === 3 * 50_000 && h.usedToday === 2 && Number(c1.callsExempt) - Number(c0.callsExempt) === 2, `settle goes through: 3 paid charged, exempt clamped to today's 2 (2 dropped) (round 1: ExemptQuota for ever)`);
}

/* ---------------- A2-04 ---------------- */
section('A2-04: one notary per tab (gateway); residual before the first settle');
{
  const o = await fresh(10);
  const t = await openTab(o, 0, 1_000_000); // 20 calls
  const M2 = meterOf(2), M3 = meterOf(3);
  let a2 = 0, a3 = 0;
  for (let k = 0; k < 21; k++) { try { await call(M2, t); a2++; } catch {} try { await call(M3, t); a3++; } catch {} }
  ok(a2 === 20 && a3 === 20, `RESIDUAL: before any settle the tab's meters are empty, so notary 2 admitted ${a2} and notary 3 admitted ${a3} on a deposit worth 20`);
  await send(ops, await settleIxs(2, t.key, M2.view(t.key.toBase58())), 'settle 2');
  await refusedMeter(call(M3, t), 'tab_other_notary', 'after notary 2\'s settle lands, notary 3\'s gateway refuses the tab (tab_other_notary)');
  const T = await ap.fetch('tab', t.key);
  ok(Number(T.settled) === 1_000_000, `still 40 sealed paid calls, ${Number(T.settled) / 50_000} paid for: the fix holds only once a settle is on chain (the settler settles daily or at 2,000 calls)`);
}

/* ---------------- A2-05 ---------------- */
section('A2-05: free_meter, and the gateway refuses a tab another notary meters');
{
  const o = await fresh(10);
  const t = await openTab(o, 0, SOL / 10);
  for (let i = 4; i < 8; i++) await send(ops, await rawSettle(i, t.key, 1), 'settle ' + i); // four meters (notaries 4..7)
  const M0 = meterOf(0);
  await refusedMeter(call(M0, t), 'tab_other_notary', 'notary 0\'s gateway refuses the tab (round 1: admitted calls it could never settle)');
  await send(admin, [await retireIx(4)], 'retire 4');
  const freeIx = async i => m.freeMeter().accountsPartial({ config: K.config, notary: K.notary(N[i].publicKey), tab: t.key }).instruction();
  await refused(send(ops, [await freeIx(4)]), 'NotaryState', 'free_meter within retire_settle_slots: refused (its final settles may still land)');
  await refused(send(ops, [await freeIx(5)]), 'NotaryState', 'free_meter of an active notary: refused');
  await waitSlots(8);
  await send(ops, [await freeIx(4)], 'free 4');
  const T = await ap.fetch('tab', t.key);
  ok(T.meters.filter(x => x.notary === 0).length === 1, 'free_meter after the window: the retired notary\'s slot is free');
  await send(ops, await rawSettle(0, t.key, 1), 'settle 0');
  ok((await ap.fetch('tab', t.key)).meters.some(x => x.notary === 1), 'a fifth notary now settles the tab (round 1: MeterFull for ever)');
  // liveness: a tab metered by an active notary is refused by every other notary's gateway (two notaries behind one base URL)
  const t2 = await openTab(o, 1, SOL / 100);
  const M6 = meterOf(6), M7 = meterOf(7);
  await call(M6, t2);
  await send(ops, await settleIxs(6, t2.key, M6.view(t2.key.toBase58())), 'settle 6');
  await refusedMeter(call(M7, t2), 'tab_other_notary', 'NEW (availability): an open tab is refused by every notary but the one that settled it first, while that notary is active');
}

/* ---------------- A2-07 ---------------- */
section('A2-07: a retired notary settles only within retire_settle_slots');
{
  const o = await fresh(10);
  const t = await openTab(o, 0, SOL / 10);
  await send(ops, await rawSettle(3, t.key, 10), 'settle 3 (accrual)');
  const acc = BigInt((await ap.fetch('notary', K.notary(N[3].publicKey))).witnessAccrued.toString());
  const tr0 = await lam(K.pool(3)), wp0 = await lam(K.pool(1));
  await send(admin, [await retireIx(3)], 'retire 3');
  ok((await lam(K.pool(3))) - tr0 === acc && wp0 - (await lam(K.pool(1))) === acc && Number((await ap.fetch('notary', K.notary(N[3].publicKey))).witnessAccrued) === 0, `retire_notary moves its unassigned witness accrual (${acc}) to the treasury`);
  const T0 = await ap.fetch('tab', t.key), tr1 = await lam(K.pool(3)), wp1 = await lam(K.pool(1));
  await send(ops, await rawSettle(3, t.key, 20, 2_000_000), 'final settle inside the window');
  const T1 = await ap.fetch('tab', t.key);
  const amt = Number(T1.settled) - Number(T0.settled);
  ok(amt === 10 * 50_000 && (await lam(K.pool(1))) === wp1 && (await lam(K.pool(3))) - tr1 === BigInt(Math.floor(amt * 0.15) + amt - Math.floor(amt * 0.55) - Math.floor(amt * 0.15) - Math.floor(amt * 0.2)), 'a final settle inside the window lands; its witness share goes to the treasury, not the pool');
  await waitSlots(8);
  await refused(send(ops, await rawSettle(3, t.key, 1000, 3_000_000)), 'NotaryState', 'after retire_settle_slots the retired key settles nothing (round 1: charged 999 unserved calls)');
}

/* ---------------- A2-09 ---------------- */
section('A2-09: a promise signed for another cluster is refused');
{
  const o = await fresh(10);
  const t = await openTab(o, 0, SOL / 10);
  await send(ops, await rawSettle(5, t.key, 40), 'bond 5');
  const foreign = H('devnet genesis');
  const fslot = (await slot()) + 100_000_000;
  const anyone = await fresh(2);
  const lateIx = async (dom, issue) => [ap.ed25519(N[5], A.promiseMsg(PID, dom, N[5].publicKey, 0, 0, H('leaf'), issue)), await m.proveLate(new BN(0), 0, [...H('leaf')], new BN(issue), null).accountsPartial({ prover: anyone.publicKey, recipient: anyone.publicKey, config: K.config, notary: K.notary(N[5].publicKey), batchLog: logs[5], fidelity: K.pool(2), instructions: K.instructions, epoch: null }).instruction()];
  await refused(send(anyone, await lateIx(foreign, fslot)), 'WrongMessage', 'prove_late with a promise signed for another cluster\'s domain: WrongMessage (round 1: notary faulted, bond taken)');
  ok((await ap.fetch('notary', K.notary(N[5].publicKey))).status === 1, 'notary 5 stays active with its bond');
  const sameDomainSim = await (async () => { try { await send(anyone, await lateIx(DOMAIN, fslot)); return 'sent'; } catch (e) { return errText(e); } })();
  ok(sameDomainSim === 'sent' && (await ap.fetch('notary', K.notary(N[5].publicKey))).status === 3, 'control: the same promise with this cluster\'s domain is (still) a fault: only the domain made the difference');
}

/* ---------------- A2-11 ---------------- */
section('A2-11: batch_slots no longer gates post_batch');
{
  const i = 6;
  let s = (await slot()) - 1;
  await send(admin, await postIxs(i, 0, A.leafHash(rcpt(i, 0)), s), 'post 0');
  await send(admin, [await m.setParams({ ...params, batchSlots: new BN(50) }).accountsPartial({ admin: admin.publicKey, config: K.config }).instruction()], 'batch_slots 50');
  await waitSlots(2);
  s = (await slot()) - 1;
  await send(admin, await postIxs(i, 1, A.leafHash(rcpt(i, 1)), s), 'post 1 at once');
  ok(Number((await ap.fetch('notary', K.notary(N[i].publicKey))).nextSeq) === 2, 'the next non-full batch posts at once under batch_slots 50 > max_merge_slots 8 (round 1: TooSoon, then faulted)');
  await send(admin, [await m.setParams(params).accountsPartial({ admin: admin.publicKey, config: K.config }).instruction()], 'restore');
}

/* ---------------- R2-01 ---------------- */
section('R2-01: AP-26 without on-chain spacing: rapid batches split one witness budget, they draw nothing extra');
{
  const i = 7;
  const o = await fresh(10);
  const t = await openTab(o, 0, SOL / 10);
  await send(ops, await rawSettle(i, t.key, 100), 'settle 7');
  const acc = BigInt((await ap.fetch('notary', K.notary(N[i].publicKey))).witnessAccrued.toString());
  const budgets = [];
  for (let seq = 0; seq < 6; seq++) {
    const s = (await slot()) - 1;
    await send(admin, await postIxs(i, seq, A.leafHash(rcpt(i, seq)), s), 'post ' + seq);
  }
  const L = await ap.batchLog(logs[i]);
  for (let seq = 0; seq < 6; seq++) budgets.push(L.cosign(seq).budget);
  const posted = [...Array(6).keys()].map(q => Number(L.find(q).postedSlot));
  const sum = budgets.reduce((a, b) => a + b, 0n);
  ok(posted[5] - posted[0] <= 12 && sum === acc && budgets.slice(1).every(b => b === 0n), `6 batches in ${posted[5] - posted[0]} slots: budgets ${budgets.join('/')} sum to the accrued witness share ${acc}; no extra pool draw`);
}

/* ---------------- R2-02 ---------------- */
section('R2-02: the shipped Settler drops every exempt call (it passes no Holder account)');
{
  const o = await fresh(10);
  const ata = await holderSetup(o);
  const t = await openTab(o, 0, 2_000_000);
  await send(o, [await refreshIx(o, t.key, ata)], 'refresh');
  // a notary only this tab uses: notary 0 already meters other tabs, that is fine (one notary per tab, not per notary)
  const M = meterOf(0);
  await call(M, t); await call(M, t); await call(M, t);
  const v = M.view(t.key.toBase58());
  const chain = new Chain({ rpc: RPC, programId: PID.toBase58() });
  const settler = new Settler({ chain, notary: N[0].publicKey.toBase58(), gateway: 'http://gateway.invalid', payer: LogKeypair.fromSecretKey(ops.secretKey), everySlots: 1n, log: msg => console.log('    settler: ' + msg), fetchImpl: async () => ({ ok: true, json: async () => v }) });
  const c0 = await counters();
  await waitSlots(2);
  const out = await settler.step([t.key.toBase58()]);
  const T = await ap.fetch('tab', t.key), h = await ap.fetch('holder', K.holder(o.publicKey)), c1 = await counters();
  ok(out.length === 1 && Number(T.settled) === 50_000, `the settler settled the tab (${out[0]?.why}): 1 paid call charged`);
  ok(out.length === 1 && v.exempt_calls === '2' && Number(c1.callsExempt) === Number(c0.callsExempt) && h.usedToday === 0, 'NEW (Low): its 2 exempt calls were dropped: calls_exempt unchanged and the owner\'s on-chain daily quota never consumed');
}

/* ---------------- A2-13 ---------------- */
section('A2-13 (disclosed, unchanged): wind-down vs a provable fault');
{
  const i = 2; // notary 2 holds a bond from A2-04
  const nb = await ap.fetch('notary', K.notary(N[i].publicKey));
  const bond = BigInt(nb.bond.toString()) + BigInt(nb.opsEarned.toString());
  const issue = await slot(), leaf = H('promised, never posted');
  await waitSlots(10);
  const prover = await fresh(2);
  const proof = async who => [ap.ed25519(N[i], A.promiseMsg(PID, DOMAIN, N[i].publicKey, 0, 0, leaf, issue)), await m.proveLate(new BN(0), 0, [...leaf], new BN(issue), null).accountsPartial({ prover: who.publicKey, recipient: who.publicKey, config: K.config, notary: K.notary(N[i].publicKey), batchLog: logs[i], fidelity: K.pool(2), instructions: K.instructions, epoch: null }).instruction()];
  const { blockhash } = await conn.getLatestBlockhash('confirmed');
  const tx = new web3.VersionedTransaction(new web3.TransactionMessage({ payerKey: prover.publicKey, recentBlockhash: blockhash, instructions: await proof(prover) }).compileToV0Message());
  tx.sign([prover]);
  ok((await conn.simulateTransaction(tx, { sigVerify: false })).value.err === null, 'the late promise of notary 2 is provable');
  const o0 = await lam(ops.publicKey);
  await send(admin, [await m.closeBegin().accountsPartial({ admin: admin.publicKey, config: K.config }).instruction()], 'close_begin');
  await send(admin, [await m.closeNotary().accountsPartial({ admin: admin.publicKey, config: K.config, notary: K.notary(N[i].publicKey), opsPayer: ops.publicKey, batchLog: logs[i], payer: admin.publicKey }).instruction()], 'close_notary');
  ok((await lam(ops.publicKey)) - o0 === bond, `close_notary still pays the bond (${bond}) to the ops payer`);
  await refused(send(prover, await proof(prover)), 'AccountNotInitialized', 'the proof is then impossible (unchanged; disclosed in CONTRACT §2)');
}

console.log(`\naudit2 chain (round 2): ${pass}/${total}`);
fs.writeFileSync(path.join(here, 'chain-result.txt'), `audit2 chain round 2 ${new Date().toISOString()}: ${pass}/${total}\n${results.join('\n')}\n`);
process.exit(pass === total ? 0 : 1);
