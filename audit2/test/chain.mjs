// Audit 2 (independent second audit), round 4: on-chain proofs on a local validator with the quick build of origin/main
// (program bc4a570, gateway be13dfd, verifier cfcb29d, examples d60c7a1), run by `zsh audit2/test/chain.sh run`.
// The gateway's own Meter (gateway/src/meter.mjs) reads the tabs from the chain and signs reserve and settle messages; the log's Settler
// submits them where it applies; the bounty (programs/consumer) and the resolver (examples/programs/resolver) are the built programs.
// Every section replays its earlier attack and asserts the fix, or names what is left:
//   A2-04/16  reservations in quarter steps: two notaries share a 20-call tab and never admit more than the deposit; a raw race,
//             replay / rollback / wrong generation / wrong signer; a closing tab; free_meter releases a retired notary's reservation.
//   A2-17     the settler passes the Holder.   A2-19  the daily cap is taken at reserve: lowering it later does not stop the settle.
//   A2-20/21  bounty: the claimer opens a receipt someone contested with first; one order across notaries; cancel after the deadline.
//   A2-22     resolver: only published receipts count and anyone contests with an earlier one. RESIDUAL: a caller that cuts its own
//             stream gets a receipt with the upstream_error flag, which the resolver does not count.
//   A2-18/23/11  budget-less batches wait min(batch_slots, max_merge_slots) / 2, a full batch never waits.
//   A2-24     the gateway re-reads its notary's status: a faulted notary's gateway refuses.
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
ok((await Promise.all(N.map(nk => ap.fetch('notary', K.notary(nk.publicKey))))).every((x, i) => x.status === 1 && x.index === i) && Buffer.from((await ap.fetch('config', K.config)).domain).equals(DOMAIN), 'origin/main build: config with the cluster domain, four grade B notaries active');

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
const rcpt = (i, seq, index, o = {}) => A.encodeReceipt({ version: 1, notary: N[i].publicKey.toBuffer(), batch_seq: seq, leaf_index: index, provider_id: 1, endpoint_id: 1, model_requested: 'm', model_reported: 'm', request_commit: o.req ?? H(`r${seq}${index}`), response_commit: o.resp ?? H('b'), usage_in: o.usage ?? 1, usage_out: 1, provider_request_id_hash: H('c'), tls_spki_hash: H('d'), after_blockhash: H('e'), after_slot: o.after ?? 1, t_start_ms: 1, t_end_ms: 2, tab: o.tab ? o.tab.toBuffer() : Buffer.alloc(32), flags: o.flags ?? 2 });
const mkBatch = (i, seq, list) => { const receipts = list.map((o, k) => rcpt(i, seq, k, o)); const leaves = receipts.map(A.leafHash); return { i, seq, receipts, leaves, root: A.merkleRoot(leaves), size: list.length }; };
const postIxs = async b => { const s = (await slot()) - 1; return [ap.ed25519(N[b.i], A.headMsg(PID, DOMAIN, N[b.i].publicKey, b.seq, b.size, b.root, s, s)), await m.postBatch(new BN(b.seq), [...b.root], b.size, new BN(s), new BN(s)).accountsPartial({ payer: admin.publicKey, config: K.config, notary: K.notary(N[b.i].publicKey), batchLog: logs[b.i], instructions: K.instructions }).instruction()]; };
const post = async b => send(admin, await postIxs(b), 'post');
const proofOf = (b, k) => A.inclusionProof(k, b.leaves).map(p => [...p]);
const verifyAcc = i => ({ apostille: PID, config: K.config, notary: K.notary(N[i].publicKey), batchLog: logs[i], epoch: null });
const counters = async () => (await ap.fetch('config', K.config)).counters;

/** a paid call the way the SDK makes it: on 402 tab_reserve fetch the notary's offer, submit `reserve`, repeat once */
const callR = async (i, meter, tab) => {
  try { return await call(meter, tab); } catch (e) {
    if (e.code !== 'tab_reserve') throw e;
    await send(ops, await reserveOffer(i, tab.key, await offerOf(meter, tab)), 'reserve');
    return call(meter, tab);
  }
};
const unspentOf = T => T.meters.reduce((a, x) => a + Number(x.reserved) - Number(x.charged), 0);

/* ---------------- A2-04 / A2-16: reservations ---------------- */
section('A2-04/A2-16: per-notary reservations in quarter steps');
let tRace;
{
  const o = await fresh(10);
  const t = await openTab(o, 0, 1_000_000); // 20 calls
  const M0 = meterOf(0), M1 = meterOf(1);
  await refusedMeter(call(M0, t), 'tab_reserve', 'a fresh tab: no paid call before the notary holds a reservation (402 tab_reserve)');
  const first = await offerOf(M0, t);
  ok(first.needed && first.added === '250000', `the gateway asks for a quarter of the free deposit: 5 of 20 calls (${first.added}) (round 3: the default step took a small tab whole)`);
  let a0 = 0, a1 = 0, last = [null, null];
  for (let k = 0; k < 30; k++) {
    try { await callR(0, M0, t); a0++; } catch (e) { last[0] = e.code; }
    try { await callR(1, M1, t); a1++; } catch (e) { last[1] = e.code; }
  }
  const Tm = await ap.fetch('tab', t.key);
  ok(a0 + a1 === 20 && a0 > 0 && a1 > 0 && unspentOf(Tm) <= 1_000_000, `two notaries serve one 20-call tab through the SDK flow: notary 0 ${a0} calls, notary 1 ${a1} calls, 20 in all, then ${last.join(' / ')} (A2-04, A2-16)`);
  await send(ops, await settleIxs(0, t.key, M0.view(t.key.toBase58())), 'settle 0');
  await send(ops, await settleIxs(1, t.key, M1.view(t.key.toBase58())), 'settle 1');
  const T = await ap.fetch('tab', t.key);
  ok(Number(T.settled) === 1_000_000 && Number(T.meters[0].paid) + Number(T.meters[1].paid) === 20, 'both settle in full: 20 sealed paid calls, 20 paid for');

  // the race and the message rules, with messages the notary keys sign directly
  tRace = await openTab(o, 1, 1_000_000);
  await send(ops, await rawReserve(0, tRace.key, 600_000), 'reserve 0');
  await refused(send(ops, await rawReserve(1, tRace.key, 600_000)), 'NoAllowance', 'race: two notaries sign 600,000 each of a 1,000,000 deposit: the second is refused on chain (NoAllowance)');
  await refused(send(ops, await rawReserve(0, tRace.key, 600_000)), 'NothingToSettle', 'replay of a landed cumulative reserve message: moves nothing');
  await refused(send(ops, await rawReserve(0, tRace.key, 599_999)), 'MeterBackwards', 'a lower cumulative reservation (rollback): MeterBackwards');
  await refused(send(ops, await reserveIxs(0, tRace.key, 650_000, A.reserveMsg(PID, DOMAIN, tRace.key, 1, 650_000))), 'WrongMessage', 'a reserve message of another tab generation: WrongMessage');
  await refused(send(ops, [ap.ed25519(N[1], A.reserveMsg(PID, DOMAIN, tRace.key, Number((await ap.fetch('tab', tRace.key)).openedSlot), 650_000)), (await reserveIxs(0, tRace.key, 650_000, Buffer.alloc(1)))[1]]), 'WrongSigner', 'a reservation for notary 0 signed by another notary: WrongSigner');

  // a 40-call tab and two notaries; free_meter; a closing tab
  const t3 = await openTab(o, 2, 2_000_000);
  const M2 = meterOf(2), M3 = meterOf(3);
  await callR(2, M2, t3);
  await callR(3, M3, t3);
  const T3 = await ap.fetch('tab', t3.key);
  ok(Number(T3.meters[0].reserved) === 500_000 && Number(T3.meters[1].reserved) === 350_000, `A2-16 residual closed: on a 40-call tab notary 2 reserves 10 calls and notary 3 the next quarter (7): both serve it (round 3: notary 3 got 402 tab_empty)`);
  await send(admin, [await m.retireNotary().accountsPartial({ admin: admin.publicKey, config: K.config, notary: K.notary(N[2].publicKey), witnessPool: K.pool(1), treasury: K.pool(3) }).instruction()], 'retire 2');
  const freeIx = await m.freeMeter().accountsPartial({ config: K.config, notary: K.notary(N[2].publicKey), tab: t3.key }).instruction();
  await refused(send(ops, [freeIx]), 'NotaryState', 'free_meter inside the retired notary\'s settle window: refused (its reservation still backs its final settle)');
  await send(ops, await settleIxs(2, t3.key, M2.view(t3.key.toBase58())), 'final settle 2');
  await waitSlots(12);
  await send(ops, [freeIx], 'free 2');
  const T3b = await ap.fetch('tab', t3.key);
  ok(!T3b.meters.some(x => x.notary === 3) && unspentOf(T3b) === 350_000, 'after the window free_meter clears the retired notary\'s slot and releases its unspent reservation (450,000)');
  await send(o, [await m.requestClose().accountsPartial({ owner: o.publicKey, config: K.config, tab: t3.key }).instruction()], 'request close');
  await refused(send(ops, await rawReserve(3, t3.key, 400_000)), 'TabClosing', 'reserve on a closing tab: TabClosing');
  // the gateway reads the tab at `confirmed` (and keeps a fresh read for 400 ms): give it up to 3 s to see the close request
  let closing = null;
  for (let k = 0; k < 10 && closing !== 'tab_closing'; k++) { closing = await offerOf(M3, t3).then(() => 'offered', e => e.code); if (closing !== 'tab_closing') await sleep(300); }
  ok(closing === 'tab_closing', 'and the gateway offers none once it reads the close request (tab_closing)');
}

/* ---------------- A2-19: the daily cap ---------------- */
section('A2-19: the daily cap is taken at reserve');
{
  const o = await fresh(10);
  const t = await openTab(o, 0, 10_000_000); // 200 calls, daily cap 1 SOL
  const M = meterOf(0);
  for (let k = 0; k < 30; k++) await callR(0, M, t);
  const T0 = await ap.fetch('tab', t.key);
  const before = await lam(o.publicKey);
  await send(o, [
    await m.setTab([...T0.sessionKeyHash], new BN(50_000)).accountsPartial({ owner: o.publicKey, config: K.config, tab: t.key }).instruction(),
    await m.requestClose().accountsPartial({ owner: o.publicKey, config: K.config, tab: t.key }).instruction(),
  ], 'set_tab(daily_cap = one call) + request_close');
  const out = await settlerOf(0, M).step([t.key.toBase58()]);
  const T1 = await ap.fetch('tab', t.key);
  ok(Number(T0.spentToday) === Number(T0.meters[0].reserved) && out[0]?.why === 'closing' && Number(T1.settled) === 30 * 50_000 && Number(T1.meters[0].paid) === 30, `the round-3 attack: 30 paid calls, then daily_cap lowered to one call and close: the settler charges all 30 (settled ${T1.settled}) (round 3: 1 of 30)`);
  await waitSlots(6);
  await send(ops, [await m.closeTab().accountsPartial({ config: K.config, tab: t.key, owner: o.publicKey }).instruction()], 'close');
  const back = (await lam(o.publicKey)) - before;
  ok(back > 11_500_000n && back < 12_500_000n, `close_tab returns the deposit less the 30 calls (+${back} lamports incl. rent)`);
  // and a lowered cap does bound what may be reserved from then on
  const owner2 = tRace.owner;
  const TR = await ap.fetch('tab', tRace.key);
  await send(owner2, [await m.setTab([...TR.sessionKeyHash], new BN(50_000)).accountsPartial({ owner: owner2.publicKey, config: K.config, tab: tRace.key }).instruction()], 'lower the cap of the race tab');
  await refused(send(ops, await rawReserve(0, tRace.key, 650_000)), 'OverDailyCap', 'after the cap is lowered below what was reserved today, a further reservation is refused (OverDailyCap)');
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
  ok(x.every(y => y.exempt) && Number(c1.callsExempt) - Number(c0.callsExempt) === 2 && h.usedToday === 2 && Number(T.settled) === 50_000 && Number(T.meters[0].reserved) > 0, 'the settler sent the notary\'s reserve, then settled: 2 exempt calls counted on the owner\'s quota, 1 paid call charged');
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
  const openB = async (id, q) => cons.m.openBounty(new BN(id), [...H('m')], 0, 0, [...reqC(q)], Buffer.from('YES'), false, new BN(WINDOW), new BN(WINDOW), new BN(SOL / 2)).accountsPartial({ creator: creator.publicKey, bounty: bountyAddr(id) }).instruction();
  await send(creator, [await openB(0, Q), await openB(1, Q2), await openB(2, Q)], 'bounties');
  bountyAt = Number((await cons.fetch('bounty', bountyAddr(1))).openedSlot);
  // notary 1: a dummy batch 0, then batch 1 holds the claimer's first answer to Q2: NO. Notary 0: batch 0 holds its only answer to Q
  // (YES) and its second answer to Q2 (YES), made after the NO in the same clock tick (same after_slot). The order is (after_slot,
  // leaf) now: the NO is given the smaller leaf here (a field varied until it is), so it is the earlier one by the program's rule.
  await post(mkBatch(1, 0, [{}]));
  const yes2 = { after: bountyAt, tab: cTab.key, req: reqC(Q2), resp: respC(R_YES) };
  const yesLeaf = A.leafHash(rcpt(0, 0, 1, yes2));
  let u = 1;
  while (Buffer.compare(A.leafHash(rcpt(1, 1, 0, { after: bountyAt, tab: cTab.key, req: reqC(Q2), resp: respC(R_NO), usage: u })), yesLeaf) >= 0) u++;
  B1 = mkBatch(1, 1, [{ after: bountyAt, tab: cTab.key, req: reqC(Q2), resp: respC(R_NO), usage: u }]);
  await post(B1);
  B0 = mkBatch(0, 0, [{ after: bountyAt, tab: cTab.key, req: reqC(Q), resp: respC(R_YES) }, yes2]);
  await post(B0);

  const v = await simulate([await m.verify(Buffer.from(B0.receipts[0]), proofOf(B0, 0), null).accountsPartial({ config: K.config, notary: K.notary(N[0].publicKey), batchLog: logs[0], epoch: null }).instruction()]);
  const raw = Buffer.from(v.returnData.data[0], 'base64');
  const ns = await simulate([await m.notaryStatus().accountsPartial({ notary: K.notary(N[2].publicKey) }).instruction()]);
  const nraw = Buffer.from(ns.returnData.data[0], 'base64');
  ok(raw.length === 401 && raw[0] === 2 && v.returnData.programId === PID.toBase58() && nraw.length === 79 && nraw[0] === 1 && ns.returnData.programId === PID.toBase58() && nraw.subarray(1, 33).equals(N[2].publicKey.toBuffer()) && nraw[36] === 2, 'verify: 401 B, version 2; notary_status: 79 B, version 1, the retired notary 2 reads status 2; both are the Apostille program\'s return data');
  await refused(send(stranger, [await cons.m.contest(Buffer.from(B0.receipts[0]), proofOf(B0, 0), null).accountsPartial({ bounty: bountyAddr(0), ...verifyAcc(0), apostille: C }).instruction()]), 'InvalidProgramId', 'bounty: another program in place of Apostille is refused before the CPI');

  section('A2-20 / A2-21: bounty');
  const stage = async (who, id, req, resp) => {
    const bytes = Buffer.concat([req, resp]);
    await send(who, [await cons.m.stageOpen(bytes.length, req.length).accountsPartial({ claimer: who.publicKey, bounty: bountyAddr(id), stage: stageAddr(who, id) }).instruction(), await cons.m.stageWrite(0, bytes).accountsPartial({ claimer: who.publicKey, stage: stageAddr(who, id) }).instruction()], 'stage');
  };
  const submitIx = async (id, b, k, i) => cons.m.submit(Buffer.from(b.receipts[k]), proofOf(b, k), null, [...SALT]).accountsPartial({ claimer: claimer.publicKey, tab: cTab.key, bounty: bountyAddr(id), stage: stageAddr(claimer, id), ...verifyAcc(i) }).instruction();
  const contestIx = async (id, b, k, i) => cons.m.contest(Buffer.from(b.receipts[k]), proofOf(b, k), null).accountsPartial({ bounty: bountyAddr(id), ...verifyAcc(i) }).instruction();
  const finishIx = async (id, payee) => cons.m.finish().accountsPartial({ bounty: bountyAddr(id), creator: creator.publicKey, payee }).instruction();
  const cancelIx = async id => cons.m.cancel().accountsPartial({ bounty: bountyAddr(id), creator: creator.publicKey }).instruction();
  // bounty 0: the round-3 attack: a stranger contests with the claimer's own (first, YES) receipt before the claimer's submit
  await stage(claimer, 0, Q, R_YES);
  await send(stranger, [await contestIx(0, B0, 0, 0)], 'contest with the claimer\'s receipt');
  await send(claimer, [await submitIx(0, B0, 0, 0)], 'the claimer opens the same receipt');
  const b0 = await cons.fetch('bounty', bountyAddr(0));
  ok(b0.bestYes && b0.bestClaimer.equals(claimer.publicKey), 'A2-20 fixed: the claimer\'s submit opens the receipt a stranger contested with first (round 3: NotEarlier)');
  await refused(send(stranger, [await contestIx(0, B0, 0, 0)]), 'NotEarlier', 'and a contest with the opened receipt changes nothing');
  await refused(send(stranger, [await cancelIx(0)]), 'NotCancellable', 'cancel on a bounty with a receipt shown: refused');
  // bounty 1: two notaries
  await stage(claimer, 1, Q2, R_YES);
  await send(claimer, [await submitIx(1, B0, 1, 0)], 'submit the later YES (notary 0, seq 0)');
  await send(stranger, [await contestIx(1, B1, 0, 1)], 'contest with the earlier NO (notary 1, seq 1)');
  ok(!(await cons.fetch('bounty', bountyAddr(1))).bestYes, 'A2-21 fixed: the earlier NO of notary 1 (a higher seq of its own) replaces the YES of notary 0: one order across notaries, (after_slot, leaf) (round 3: NotEarlier, the YES was paid)');
  await refused(send(stranger, [await finishIx(2, creator.publicKey)]), 'WindowOpen', 'a bounty nobody showed a receipt for: finish refused');
  await refused(send(stranger, [await cancelIx(2)]), 'NotCancellable', 'cancel before the deadline: refused');
  await waitSlots(WINDOW + 2);
  const k0 = await lam(claimer.publicKey);
  await send(stranger, [await finishIx(0, claimer.publicKey)], 'finish 0');
  ok((await lam(claimer.publicKey)) - k0 === BigInt(SOL / 2), 'bounty 0 pays the claimer of the first sealed yes (0.5 SOL)');
  let c0 = await lam(creator.publicKey);
  await send(stranger, [await finishIx(1, creator.publicKey)], 'finish 1');
  ok((await lam(creator.publicKey)) - c0 >= BigInt(SOL / 2), 'bounty 1 returns to the creator: the resampled YES does not pay');
  c0 = await lam(creator.publicKey);
  await send(stranger, [await cancelIx(2)], 'cancel 2');
  ok((await lam(creator.publicKey)) - c0 >= BigInt(SOL / 2), 'A2-21 fixed: after the deadline `cancel` returns the escrow of a bounty nobody showed a receipt for');
  await refused(send(stranger, [await finishIx(0, claimer.publicKey)]), 'AccountNotInitialized', 'finish twice: the bounty is closed, no second payout');
}

/* ---------------- resolver ---------------- */
section('A2-22: resolver: published receipts and contest; residual: a cut stream does not count');
{
  const RP = reso.PID;
  const creator = await fresh(5), caller = await fresh(5), honest = await fresh(5);
  const PUB = 2 | 4, CUT = 2 | 4 | 32; // salted + published; + upstream_error (what the gateway seals when the caller drops the stream)
  const WINDOW = 8;
  const open = await slot();
  const mkQ = async (id, rq) => {
    const question = PublicKey.findProgramAddressSync([Buffer.from('question'), creator.publicKey.toBuffer(), new BN(id).toArrayLike(Buffer, 'le', 8)], RP)[0];
    await send(creator, [await reso.m.createQuestion(new BN(id), [...rq], [...H('m')], 0, 0, new BN(open), new BN(WINDOW), 'YES', 'NO').accountsPartial({ creator: creator.publicKey, question }).instruction()], 'question');
    return question;
  };
  const rq1 = H('question 1, canonical request'), rq2 = H('question 2, canonical request');
  const q1 = await mkQ(1, rq1), q2 = await mkQ(2, rq2);
  const yes = Buffer.from('{"body":{"text":"YES"},"status":200,"v":1}'), no = Buffer.from('{"body":{"text":"NO"},"status":200,"v":1}');
  // question 1: the caller's first published answer is NO, its second YES. Question 2: the caller cut its first stream when it read
  // NO (the gateway sealed it published + upstream_error), then got a YES.
  const b = mkBatch(0, 1, [
    { after: open + 1, req: rq1, resp: respC(no), flags: PUB }, { after: open + 2, req: rq1, resp: respC(yes), flags: PUB },
    { after: open + 1, req: rq2, resp: respC(no), flags: CUT }, { after: open + 2, req: rq2, resp: respC(yes), flags: PUB },
    { after: open + 1, req: rq1, resp: respC(no), flags: 2 },
  ]);
  await waitSlots(3);
  await post(b);
  const revealOf = (q, who) => PublicKey.findProgramAddressSync([Buffer.from('reveal'), q.toBuffer(), who.publicKey.toBuffer()], RP)[0];
  const submitIxs = async (q, who, k, bytes, first = true) => [
    ...(first ? [await reso.m.openReveal().accountsPartial({ submitter: who.publicKey, question: q, reveal: revealOf(q, who) }).instruction()] : []),
    await reso.m.stage(0, bytes).accountsPartial({ submitter: who.publicKey, reveal: revealOf(q, who) }).instruction(),
    await reso.m.submit([...SALT], Buffer.from(b.receipts[k]), proofOf(b, k), null).accountsPartial({ submitter: who.publicKey, question: q, reveal: revealOf(q, who), ...verifyAcc(0) }).instruction(),
  ];
  const contestIx = async (q, who, k) => reso.m.contest(Buffer.from(b.receipts[k]), proofOf(b, k), null).accountsPartial({ contester: who.publicKey, question: q, ...verifyAcc(0) }).instruction();
  const finalizeIx = async q => reso.m.finalize().accountsPartial({ question: q, apostille: PID, notary: K.notary(N[0].publicKey) }).instruction();
  await send(caller, await submitIxs(q1, caller, 1, yes), 'the caller opens its second answer only', [], 600_000);
  await refused(send(honest, [await contestIx(q1, honest, 4)]), 'NotPublished', 'an unpublished receipt does not count');
  await send(honest, [await contestIx(q1, honest, 0)], 'a third party shows the earlier receipt, no text needed');
  await refused(send(honest, [await finalizeIx(q1)]), 'Unopened', 'the question cannot be finalized while the earliest receipt shown is unopened');
  await send(honest, await submitIxs(q1, honest, 0, no), 'and opens it from the public Register text', [], 600_000);
  ok((await reso.fetch('question', q1)).answer === 2, 'A2-22 fixed for completed calls: the earlier published NO replaces the caller\'s YES (round 3: nobody but the caller could open it)');
  // question 2: the cut stream
  await send(caller, await submitIxs(q2, caller, 3, yes), 'question 2: the caller opens its YES', [], 600_000);
  await refused(send(honest, [await contestIx(q2, honest, 2)]), 'NotPublished', 'RESIDUAL: the earlier answer the caller cut (published, upstream_error flag) cannot be shown: `eligible` drops every receipt with that flag');
  await waitSlots(WINDOW + 2);
  await send(honest, [await finalizeIx(q2)], 'finalize 2');
  const Q2a = await reso.fetch('question', q2);
  ok((Q2a.final ?? Q2a.final_) && Q2a.answer === 1, 'RESIDUAL A2-22: question 2 is frozen as YES although the caller\'s earlier published call answered NO: a caller that drops its stream on an unwanted answer still picks its sample');
  await send(honest, [await finalizeIx(q1)], 'finalize 1');
  const Q1a = await reso.fetch('question', q1);
  ok((Q1a.final ?? Q1a.final_) && Q1a.answer === 2, 'question 1 is frozen as NO, the earliest published answer');
}

/* ---------------- A2-18 / A2-23 / A2-11 / A2-24 ---------------- */
section('A2-18 / A2-23 / A2-11 / A2-24');
{
  const i = 3;
  const o = await fresh(10);
  const t = await openTab(o, 0, 5_000_000);
  await send(ops, await rawReserve(i, t.key, 5_000_000), 'reserve 3');
  const Mx = meterOf(i, { notaryIndex: null }); // as a deployed gateway: its index and status come from the chain
  await call(Mx, t);
  let seq = 0;
  await post(mkBatch(i, seq++, [{}]));
  await refused(post(mkBatch(i, seq, [{}])), 'FreeBatchTooSoon', 'A2-18: a second batch with no witness budget right after the first: FreeBatchTooSoon (min(batch_slots 16, max_merge 12) / 2 = 6 slots)');
  await post(mkBatch(i, seq++, Array(8).fill({})));
  ok(Number((await ap.fetch('notary', K.notary(N[i].publicKey))).nextSeq) === 2, 'A2-23 fixed: a full batch (max_leaves) with no budget posts at once (round 3: FreeBatchTooSoon)');
  // A2-11: the admin's batch_slots no longer outruns a notary's merge window
  await setParams({ ...params, batchSlots: new BN(60) });
  await refused(post(mkBatch(i, seq, [{}])), 'FreeBatchTooSoon', 'under batch_slots 60 a budget-less batch right after another still waits');
  await waitSlots(7);
  await post(mkBatch(i, seq++, [{}]));
  ok((await ap.fetch('notary', K.notary(N[i].publicKey))).status === 1 && Number((await ap.fetch('notary', K.notary(N[i].publicKey))).nextSeq) === 3, 'A2-11 fixed: the wait is min(batch_slots, max_merge_slots) / 2 = 6 slots, inside the notary\'s merge window of 12: it posts in time (round 3: 30 slots, faulted)');
  // a dust budget still lifts the limit (Info)
  const s0 = await slot();
  for (let k = 1; k <= 2; k++) { await send(ops, await rawSettle(i, t.key, k), 'settle 1 call'); await post(mkBatch(i, seq++, [{}])); }
  const L = await ap.batchLog(logs[i]);
  ok([3, 4].every(q => L.cosign(q).budget === 7_500n) && (await slot()) - s0 < 12, `Info (A2-18 residual): 2 batches in ${(await slot()) - s0} slots, each with a dust budget of 7,500 lamports (one settled call): no wait applies; a cosigner earns 1,071 lamports per 5,000-lamport cosign`);
  // A2-24: fault the notary (a promise with an issue slot in the future is itself a fault), then ask its gateway
  const anyone = await fresh(2);
  const future = (await slot()) + 1_000_000, leaf = H('x');
  await send(anyone, [ap.ed25519(N[i], A.promiseMsg(PID, DOMAIN, N[i].publicKey, seq, 0, leaf, future)), await m.proveLate(new BN(seq), 0, [...leaf], new BN(future), null).accountsPartial({ prover: anyone.publicKey, recipient: anyone.publicKey, config: K.config, notary: K.notary(N[i].publicKey), batchLog: logs[i], fidelity: K.pool(2), instructions: K.instructions, epoch: null }).instruction()], 'fault 3');
  await sleep(4_000);
  await refusedMeter(call(Mx, t), 'notary_inactive', 'A2-24 fixed: 4 s after the fault the notary\'s gateway refuses tab calls (503 notary_inactive) (round 3: 3 of 3 admitted)');
}

console.log(`\naudit2 chain (round 4): ${pass}/${total}`);
fs.writeFileSync(path.join(here, 'chain-result.txt'), `audit2 chain round 4 ${new Date().toISOString()}: ${pass}/${total}\n${results.join('\n')}\n`);
process.exit(pass === total ? 0 : 1);
