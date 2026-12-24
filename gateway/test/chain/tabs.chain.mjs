#!/usr/bin/env node
// Tabs on a real local validator with the program's quick build (audit A2-04/A2-16/A2-19/A2-24, fuzz FZ-17): two gateways (notaries
// A and B, Grade B, both active on chain) serve ONE tab; each admits paid calls only inside its own on-chain reservation, the two
// together exactly the deposit, and every admitted call settles to the lamport.
//   1. a notary that is only proposed seals nothing (503 notary_inactive); the gateway reads its status, index and next_seq from the
//      Notary account and fee_per_call / day_slots / exempt_quota from the Config account (decoded by hand: this run proves the decode)
//   2. no reservation: 402 tab_reserve; GET /reserve (tab token) -> a signed reserve message for a small step (a quarter of the free
//      calls); any payer submits `reserve`; Tab.meters and Tab.spent_today show it
//   3. A and B drain the tab step by step: every offer lands (never NoAllowance / OverDailyCap), together they admit deposit / fee
//      calls, not one more; both settle; Tab.settled = the whole deposit; meters charged = paid x fee
//   4. top_up -> a new cumulative reservation; an old reserve message replayed moves nothing
//   5. a tab with a small daily cap: the offer stops at the cap, then 402 tab_daily_cap and no offer (A2-19)
//   6. a retired notary's gateway stops within seconds (503 notary_inactive, A2-24)
// Usage: npm run test:chain (starts and stops the validator on the gateway ports).
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { mockUpstream } from '../lib/mocks.mjs';
import { tempDir, writeKey } from '../lib/harness.mjs';
import { loadNotary } from '../../src/notary.mjs';
import { NotaryLog } from '../../src/log.mjs';
import { Clock } from '../../src/clock.mjs';
import { Meter } from '../../src/meter.mjs';
import { ChainTabSource } from '../../src/chain.mjs';
import { createGateway } from '../../src/server.mjs';
import { rawPublicKey, sign, sha256, tabMessage } from '../../src/receipt.mjs';
import { b64u } from '../../src/b58.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const PROGRAM_DIR = path.resolve(here, '../../../program');
const { web3, makeAp, makeSender, loadKey, sleep, bs58 } = await import(path.join(PROGRAM_DIR, 'ops.mjs'));
const { BN } = createRequire(path.join(PROGRAM_DIR, 'package.json'))('@coral-xyz/anchor');
const { Connection, Keypair, PublicKey, LAMPORTS_PER_SOL: SOL } = web3;

const RPC = process.env.APOSTILLE_CHAIN_RPC || 'http://127.0.0.1:42899';
const RUN = '/Users/artem/Desktop/sol/scratchpad/apostille-gateway/chain';
const conn = new Connection(RPC, 'confirmed');
const results = [];
const ok = (name, cond, extra = '') => { assert.ok(cond, name + (extra ? ' ' + extra : '')); results.push(name); console.log('ok  ' + name); };
const airdrop = async (k, s) => conn.confirmTransaction(await conn.requestAirdrop(new PublicKey(k), s * SOL), 'confirmed');
const waitSlots = async n => { const s0 = await conn.getSlot('confirmed'); while ((await conn.getSlot('confirmed')) < s0 + n) await sleep(200); };
const senders = new Map();
const send = (kp, ixs, label, extra = []) => { if (!senders.has(kp)) senders.set(kp, makeSender(conn, kp.publicKey, { local: true, signer: kp, quiet: true })); return senders.get(kp)(ixs, label, { extra, units: 600_000 }); };
const refused = async (p, needle) => { try { await p; return false; } catch (e) { return (e.message + '\n' + (e.logs || []).join('\n')).includes(needle); } };

// ---- chain: config, two Grade B notaries, one tab --------------------------------------------------------------------------------
const admin = loadKey(path.join(RUN, 'authority.json'));
await airdrop(admin.publicKey, 100);
const ap = makeAp(conn, admin.publicKey);
const { K, PID, m } = ap;
const genesis = await conn.getGenesisHash();
const DOMAIN = Buffer.from(bs58.decode(genesis));
await send(admin, [await m.initConfig([...DOMAIN]).accountsPartial({ admin: admin.publicKey, config: K.config, witnessPool: K.pool(1), fidelity: K.pool(2), treasury: K.pool(3), programData: K.programData }).instruction()], 'init');
let cfg = await ap.fetch('config', K.config);
await send(admin, [await m.setParams({ ...cfg.params, notaryDelay: new BN(3) }).accountsPartial({ admin: admin.publicKey, config: K.config }).instruction()], 'params');
cfg = await ap.fetch('config', K.config);
const FEE = BigInt(cfg.params.feePerCall.toString());
ok('chain: config with the local genesis hash as domain, fee ' + FEE, Buffer.from(cfg.domain).equals(DOMAIN));

const dir = tempDir('tabs-chain');
const up = await mockUpstream();
async function notaryGateway(name, reserveCalls) {
  const key = writeKey(dir, name + '.json');
  const pub = new PublicKey(key.pub);
  const log = Keypair.generate();
  await send(admin, [await ap.createBatchLogIx(admin.publicKey, log.publicKey, 'quick'),
    await m.proposeNotary(pub, 0, [...Buffer.alloc(32)], [...sha256(Buffer.from('quote ' + name))], admin.publicKey).accountsPartial({ admin: admin.publicKey, config: K.config, notary: K.notary(pub), batchLog: log.publicKey, measurement: null }).instruction()], 'propose ' + name, [log]);
  const notary = await loadNotary({ grade: 'B', keyFile: key.file, programId: PID.toBase58(), domain: genesis, pq: await (await import('../lib/pq.mjs')).testPq() });
  const nlog = new NotaryLog({ dir: path.join(dir, name, 'log'), notary });
  const clock = new Clock({ rpcs: [RPC], minAgree: 1, intervalMs: 400, onTick: t => nlog.tick(t.slot) });
  await clock.start();
  const tabs = new ChainTabSource({ rpc: RPC, programId: PID.toBase58(), ttlMs: 500, statusTtlMs: 300 });
  nlog.onClose = () => { tabs.notaryState(notary.pub, { fresh: true }).catch(() => {}); };
  const meter = new Meter({ dir: path.join(dir, name, 'meter'), tabs, notary, configFee: 1n, reserveCalls }); // configFee: overwritten from Config
  const gw = createGateway({ notary, log: nlog, clock, meter, lab: true, open: false, overrides: { anthropic: up.url }, accessLog: () => {}, notaryState: () => tabs.notaryState(notary.pub) });
  const addr = await gw.listen(0, '127.0.0.1');
  return { name, pub, notary, url: `http://127.0.0.1:${addr.port}`, gw, clock, nlog, tabs, meter };
}
const A = await notaryGateway('a', 200), B = await notaryGateway('b', 200);

const owner = Keypair.generate(), payer = Keypair.generate();
await airdrop(owner.publicKey, 5); await airdrop(payer.publicKey, 5);
const session = crypto.generateKeyPairSync('ed25519').privateKey;
const sessionPub = rawPublicKey(session);
const DEPOSIT = 20n * FEE; // min_tab_deposit = 0.001 SOL = 20 calls at 50,000
const slotNow = BigInt(await conn.getSlot('confirmed'));
async function openTab(id, dailyCapCalls) {
  const key = K.tab(owner.publicKey, id);
  await send(owner, [await m.openTab(new BN(id), new BN(DEPOSIT.toString()), [...sha256(sessionPub)], new BN((BigInt(dailyCapCalls) * FEE).toString()), 0).accountsPartial({ owner: owner.publicKey, config: K.config, tab: key }).instruction()], 'open tab ' + id);
  const e = Buffer.alloc(8); e.writeBigUInt64LE(slotNow + 100_000n);
  return { key, b58: key.toBase58(), token: b64u(Buffer.concat([key.toBuffer(), sessionPub, e, sign(session, tabMessage(PID.toBuffer(), DOMAIN, key.toBuffer(), sessionPub, slotNow + 100_000n))])) };
}
const T = await openTab(0, 1000);
const body = JSON.stringify({ model: 'claude-haiku-5-5', max_tokens: 8, messages: [{ role: 'user', content: 'hi' }] });
const call = async (g, t = T) => { const r = await fetch(g.url + '/v1/messages', { method: 'POST', headers: { 'content-type': 'application/json', 'apostille-tab': t.token }, body }); await r.arrayBuffer(); return r; };
const admit = async (g, n, t = T) => { let k = 0; for (let i = 0; i < n; i++) { const r = await call(g, t); if (r.status !== 200) return [k, r.headers.get('apostille-error')]; k++; } return [k, null]; };
const onChain = async (g, t = T) => { const n = await ap.fetch('notary', K.notary(g.pub)); const tab = await ap.fetch('tab', t.key); return { tab, notary: n, mine: tab.meters.find(x => x.notary === n.index + 1) }; };
const big = x => BigInt(x.toString());
const getReserve = async (g, t = T) => (await fetch(g.url + '/reserve', { headers: { 'apostille-tab': t.token } })).json();
const reserveIxs = async (g, o, t = T) => [ap.ed25519Sig(g.pub, Buffer.from(o.reserve_sig, 'hex'), Buffer.from(o.reserve_msg, 'hex')),
  await m.reserve(new BN(o.reserved)).accountsPartial({ config: K.config, notary: K.notary(g.pub), tab: t.key, instructions: K.instructions }).instruction()];
const settleIxs = async (g, v, t = T) => [ap.ed25519Sig(g.pub, Buffer.from(v.settle_sig, 'hex'), Buffer.from(v.settle_msg, 'hex')),
  await m.settle(new BN(v.paid_calls), new BN(v.exempt_calls), new BN(v.tokens_in), new BN(v.tokens_out), [...Buffer.from(v.meter_root, 'hex')]).accountsPartial({ config: K.config, notary: K.notary(g.pub), tab: t.key, witnessPool: K.pool(1), fidelity: K.pool(2), treasury: K.pool(3), instructions: K.instructions }).instruction()];
/** One round for a gateway: take the reservation it asks for (if any), then serve calls until it refuses. */
async function round(g, t = T) {
  const o = await getReserve(g, t);
  let landed = 0n;
  if (o.needed) { await send(payer, await reserveIxs(g, o, t), 'reserve ' + g.name); landed = BigInt(o.added); await sleep(600); } // past the fresh-read floor
  const [k, err] = await admit(g, 100, t);
  return { k, err, landed };
}

try {
  // 1. a proposed (not yet active) notary seals nothing
  let r = await call(A);
  ok('a notary that is only proposed seals nothing (503 notary_inactive)', r.status === 503 && r.headers.get('apostille-error') === 'notary_inactive');
  await waitSlots(4);
  for (const g of [A, B]) await send(payer, [await m.activateNotary().accountsPartial({ config: K.config, notary: K.notary(g.pub), measurement: null }).instruction()], 'activate ' + g.name);
  await sleep(700); // the source re-reads the Notary account every 300 ms here (3 s by default)
  const seen0 = up.seen.length;
  r = await call(A);
  ok('active on chain a moment later, no reservation yet: 402 tab_reserve, nothing upstream', r.status === 402 && r.headers.get('apostille-error') === 'tab_reserve' && up.seen.length === seen0);
  let c = await onChain(A);
  const stA = await A.tabs.notaryState(A.pub);
  ok('Notary decode = chain: index, status active, next_seq, max_merge_slots', stA.index === c.notary.index && stA.status === 1 && stA.nextSeq === big(c.notary.nextSeq) && stA.maxMergeSlots === big(c.notary.maxMergeSlots));
  ok('Config decode = chain: fee_per_call, day_slots, exempt_quota', A.meter.configFee === FEE && A.meter.daySlots === big(cfg.params.daySlots) && A.meter.exemptQuota === cfg.params.exemptQuota);

  // 2. the first reservation: a quarter of the 20 free calls
  const oA = await getReserve(A);
  ok('GET /reserve: A asks for 5 calls of a 20-call tab (not for all of it)', oA.needed && BigInt(oA.reserved) === 5n * FEE && Buffer.from(oA.reserve_msg, 'hex').length === 131);
  const stranger = Keypair.generate();
  ok('  a reserve message signed by someone else is refused on chain', await refused(send(payer, [ap.ed25519(stranger, Buffer.from(oA.reserve_msg, 'hex')), (await reserveIxs(A, oA))[1]], 'wrong signer'), 'WrongSigner'));
  await send(payer, await reserveIxs(A, oA), 'reserve A');
  c = await onChain(A);
  ok('  reserve landed (any payer): Tab.meters[A].reserved = 5 calls, Tab.spent_today counts it (A2-19)', big(c.mine.reserved) === 5n * FEE && big(c.mine.charged) === 0n && big(c.tab.spentToday) === 5n * FEE);
  const oB = await getReserve(B);
  ok('B is offered a quarter of what A does not hold (3 of 15 calls)', BigInt(oB.reserved) === 3n * FEE && BigInt(oB.free) === 15n * FEE);
  await send(payer, await reserveIxs(B, oB), 'reserve B');
  await sleep(600);

  // 3. drain: every offer the gateways sign lands; A + B admit exactly the deposit
  const got = { a: 0, b: 0 }, ends = {};
  let reserves = 2;
  for (let i = 0; i < 40 && !(ends.a === 'tab_empty' && ends.b === 'tab_empty'); i++) {
    for (const g of [A, B]) {
      const x = i === 0 ? { ...(await (async () => { const [k, err] = await admit(g, 100); return { k, err, landed: 0n }; })()) } : await round(g);
      got[g.name] += x.k; ends[g.name] = x.err;
      if (x.landed > 0n) reserves++;
    }
  }
  ok(`A and B together admit exactly the deposit: ${got.a} + ${got.b} = 20 calls, then both answer tab_empty (${reserves} reservations, none refused)`, got.a + got.b === 20 && got.a > 0 && got.b > 0 && ends.a === 'tab_empty' && ends.b === 'tab_empty', JSON.stringify({ got, ends }));
  for (const g of [A, B]) {
    const v = await (await fetch(g.url + '/meter/' + T.b58)).json();
    await send(payer, await settleIxs(g, v), 'settle ' + g.name);
  }
  c = await onChain(A);
  const cb = await onChain(B);
  ok('both settle in full: Tab.settled = the whole deposit', big(c.tab.settled) === DEPOSIT);
  ok('  meters: charged = paid x fee = reserved for both (every admitted call was paid for)', Number(c.mine.paid) === got.a && big(c.mine.charged) === BigInt(got.a) * FEE && big(c.mine.reserved) === big(c.mine.charged) && Number(cb.mine.paid) === got.b && big(cb.mine.charged) === BigInt(got.b) * FEE && big(cb.mine.reserved) === big(cb.mine.charged));

  // 4. top up 8 calls: cumulative reservation, replay refused
  await send(owner, [await m.topUp(new BN((8n * FEE).toString())).accountsPartial({ owner: owner.publicKey, config: K.config, tab: T.key }).instruction()], 'top up');
  const oA2 = await getReserve(A);
  ok('after a top-up A is offered a cumulative reservation (its charged calls + a quarter of the 8 free)', BigInt(oA2.reserved) === BigInt(got.a) * FEE + 2n * FEE, oA2.reserved);
  await send(payer, await reserveIxs(A, oA2), 'reserve A 2');
  ok('  an old reserve message replayed moves nothing (refused on chain)', await refused(send(payer, await reserveIxs(A, oA), 'replay'), 'MeterBackwards'));
  await sleep(600);
  const [ka2] = await admit(A, 2);
  ok('A admits the 2 calls it reserved from the top-up', ka2 === 2);

  // 5. a tab whose daily cap is 3 calls: the offer stops at the cap (A2-19)
  const T2 = await openTab(1, 3);
  const o2 = await getReserve(A, T2);
  ok('daily cap 3 calls: A is offered 3 calls, not its 5-call step', o2.needed && BigInt(o2.reserved) === 3n * FEE, o2.reserved);
  await send(payer, await reserveIxs(A, o2, T2), 'reserve T2');
  await sleep(600);
  const [k2, e2] = await admit(A, 10, T2);
  ok('  3 calls, then 402 tab_daily_cap and no further offer', k2 === 3 && e2 === 'tab_daily_cap' && (await getReserve(A, T2)).needed === false, `${k2} ${e2}`);

  // 6. A2-24: the admin retires B; its gateway stops within its status re-read
  await send(admin, [await m.retireNotary().accountsPartial({ admin: admin.publicKey, config: K.config, notary: K.notary(B.pub), witnessPool: K.pool(1), treasury: K.pool(3) }).instruction()], 'retire B');
  await sleep(700);
  const seenB = up.seen.length;
  r = await call(B);
  ok('a retired notary seals nothing more (503 notary_inactive, nothing upstream)', r.status === 503 && r.headers.get('apostille-error') === 'notary_inactive' && up.seen.length === seenB);
  const hb = await (await fetch(B.url + '/healthz')).json();
  ok('  /healthz shows the chain status', hb.chain.status === 'retired');
  console.log(`tabs on chain: ${results.length} checks passed`);
} finally {
  for (const g of [A, B]) { g.clock.stop(); await g.gw.close(); await g.nlog.settled(); }
  await up.close();
  fs.rmSync(dir, { recursive: true, force: true });
}
