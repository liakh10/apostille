#!/usr/bin/env node
// Tabs on a real local validator with the program's quick build (audit A2-04/A2-16, program b1af25d): two gateways (notaries A and B,
// Grade B, both active on chain) serve ONE tab; each admits paid calls only inside its own on-chain reservation, the two together never
// more than the deposit, and every admitted call settles to the lamport.
//   1. no reservation: 402 tab_reserve, nothing upstream
//   2. GET /reserve (tab token) -> the notary's signed reserve message; any payer submits `reserve`; Tab.meters shows it
//   3. A admits exactly its reservation; B is offered only what A does not hold; A + B admit deposit / fee calls, not one more
//   4. GET /meter/:tab -> signed settle messages; both settle; Tab.settled = the whole deposit; meters charged = reserved
//   5. top_up -> a new cumulative reservation -> calls again; an old reserve message replayed moves nothing
// The gateway reads the Tab (386 B, 52 B meters) and its own Notary account by getAccountInfo, decoded by hand: this run is the proof
// that the decode matches the chain. Usage: npm run test:chain (starts and stops the validator on the gateway ports).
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
  const notary = await loadNotary({ grade: 'B', keyFile: key.file, programId: PID.toBase58(), domain: genesis });
  const nlog = new NotaryLog({ dir: path.join(dir, name, 'log'), notary });
  const clock = new Clock({ rpcs: [RPC], minAgree: 1, intervalMs: 400, onTick: t => nlog.tick(t.slot) });
  await clock.start();
  const tabs = new ChainTabSource({ rpc: RPC, programId: PID.toBase58(), ttlMs: 500 });
  const meter = new Meter({ dir: path.join(dir, name, 'meter'), tabs, notary, configFee: FEE, reserveCalls, reserveLowCalls: 1 });
  const gw = createGateway({ notary, log: nlog, clock, meter, lab: true, open: false, overrides: { anthropic: up.url }, accessLog: () => {} });
  const addr = await gw.listen(0, '127.0.0.1');
  return { name, pub, notary, url: `http://127.0.0.1:${addr.port}`, gw, clock, nlog, tabs, meter };
}
const A = await notaryGateway('a', 12), B = await notaryGateway('b', 1000);

const owner = Keypair.generate(), payer = Keypair.generate();
await airdrop(owner.publicKey, 5); await airdrop(payer.publicKey, 5);
const session = crypto.generateKeyPairSync('ed25519').privateKey;
const sessionPub = rawPublicKey(session);
const DEPOSIT = 20n * FEE; // min_tab_deposit = 0.001 SOL = 20 calls at 50,000
const tabKey = K.tab(owner.publicKey, 0);
await send(owner, [await m.openTab(new BN(0), new BN(DEPOSIT.toString()), [...sha256(sessionPub)], new BN((100n * FEE).toString()), 0).accountsPartial({ owner: owner.publicKey, config: K.config, tab: tabKey }).instruction()], 'open tab');
const tabBytes = tabKey.toBuffer(), tabB58 = tabKey.toBase58();
const slotNow = BigInt(await conn.getSlot('confirmed'));
const e = Buffer.alloc(8); e.writeBigUInt64LE(slotNow + 100_000n);
const token = b64u(Buffer.concat([tabBytes, sessionPub, e, sign(session, tabMessage(PID.toBuffer(), DOMAIN, tabBytes, sessionPub, slotNow + 100_000n))]));
const body = JSON.stringify({ model: 'claude-haiku-5-5', max_tokens: 8, messages: [{ role: 'user', content: 'hi' }] });
const call = async g => { const r = await fetch(g.url + '/v1/messages', { method: 'POST', headers: { 'content-type': 'application/json', 'apostille-tab': token }, body }); await r.arrayBuffer(); return r; };
const admit = async (g, n) => { let k = 0; for (let i = 0; i < n; i++) { const r = await call(g); if (r.status !== 200) return [k, r.headers.get('apostille-error')]; k++; } return [k, null]; };
const meterOnChain = async g => { const n = await ap.fetch('notary', K.notary(g.pub)); const t = await ap.fetch('tab', tabKey); return { tab: t, mine: t.meters.find(x => x.notary === n.index + 1) }; };
const getReserve = async g => (await fetch(g.url + '/reserve', { headers: { 'apostille-tab': token } })).json();
const reserveIxs = async (g, o) => [ap.ed25519Sig(g.pub, Buffer.from(o.reserve_sig, 'hex'), Buffer.from(o.reserve_msg, 'hex')),
  await m.reserve(new BN(o.reserved)).accountsPartial({ config: K.config, notary: K.notary(g.pub), tab: tabKey, instructions: K.instructions }).instruction()];
const settleIxs = async (g, v) => [ap.ed25519Sig(g.pub, Buffer.from(v.settle_sig, 'hex'), Buffer.from(v.settle_msg, 'hex')),
  await m.settle(new BN(v.paid_calls), new BN(v.exempt_calls), new BN(v.tokens_in), new BN(v.tokens_out), [...Buffer.from(v.meter_root, 'hex')]).accountsPartial({ config: K.config, notary: K.notary(g.pub), tab: tabKey, witnessPool: K.pool(1), fidelity: K.pool(2), treasury: K.pool(3), instructions: K.instructions }).instruction()];

try {
  // a proposed (not yet active) notary admits nothing
  let r = await call(A);
  ok('a notary that is only proposed admits no tab call (503 notary_inactive)', r.status === 503 && r.headers.get('apostille-error') === 'notary_inactive');
  await waitSlots(4);
  for (const g of [A, B]) await send(payer, [await m.activateNotary().accountsPartial({ config: K.config, notary: K.notary(g.pub), measurement: null }).instruction()], 'activate ' + g.name);
  A.tabs.idxAt = 0; B.tabs.idxAt = 0; // the source re-reads the Notary account at most every 30 s; the test does not wait for that
  const nA = await ap.fetch('notary', K.notary(A.pub)), nB = await ap.fetch('notary', K.notary(B.pub));
  ok('both notaries active on chain (indexes 0 and 1)', nA.status === 1 && nB.status === 1 && nA.index !== nB.index);

  const seen0 = up.seen.length;
  r = await call(A);
  ok('no reservation yet: 402 tab_reserve, nothing upstream', r.status === 402 && r.headers.get('apostille-error') === 'tab_reserve' && up.seen.length === seen0);
  ok('the gateway read its own index from the Notary account', A.meter.notaryIndex === nA.index);

  const oA = await getReserve(A);
  ok('GET /reserve: A asks for 12 calls of the deposit', oA.needed && BigInt(oA.reserved) === 12n * FEE && Buffer.from(oA.reserve_msg, 'hex').length === 131);
  const stranger = Keypair.generate();
  ok('  a reserve message signed by someone else is refused on chain', await refused(send(payer, [ap.ed25519(stranger, Buffer.from(oA.reserve_msg, 'hex')), (await reserveIxs(A, oA))[1]], 'wrong signer'), 'WrongSigner'));
  await send(payer, await reserveIxs(A, oA), 'reserve A');
  let c = await meterOnChain(A);
  ok('  reserve landed (any payer): Tab.meters[A].reserved = 12 calls', BigInt(c.mine.reserved.toString()) === 12n * FEE && BigInt(c.mine.charged.toString()) === 0n);

  const oB = await getReserve(B);
  ok('B is offered only what A does not hold (8 calls)', BigInt(oB.reserved) === 8n * FEE && BigInt(oB.free) === 8n * FEE);
  await send(payer, await reserveIxs(B, oB), 'reserve B');
  await sleep(600); // past the tab source's fresh-read floor

  const [ka, ea] = await admit(A, 30);
  ok('A admits exactly its 12 reserved calls, then tab_empty (B holds the rest)', ka === 12 && ea === 'tab_empty', `${ka} ${ea}`);
  const [kb, eb] = await admit(B, 30);
  ok('B admits exactly its 8, then tab_empty: 20 calls for a 20-call deposit, not one more', kb === 8 && eb === 'tab_empty', `${kb} ${eb}`);

  for (const g of [A, B]) {
    const v = await (await fetch(g.url + '/meter/' + tabB58)).json();
    await send(payer, await settleIxs(g, v), 'settle ' + g.name);
  }
  c = await meterOnChain(A);
  const cb = await meterOnChain(B);
  ok('both settle in full: Tab.settled = the whole deposit', BigInt(c.tab.settled.toString()) === DEPOSIT);
  ok('  meters: A paid 12 charged 12 fees, B paid 8 charged 8 fees (every admitted call was paid for)', Number(c.mine.paid) === 12 && BigInt(c.mine.charged.toString()) === 12n * FEE && Number(cb.mine.paid) === 8 && BigInt(cb.mine.charged.toString()) === 8n * FEE);

  // top up 5 calls: A (asked first) reserves them, cumulative
  await send(owner, [await m.topUp(new BN((5n * FEE).toString())).accountsPartial({ owner: owner.publicKey, config: K.config, tab: tabKey }).instruction()], 'top up');
  const oA2 = await getReserve(A);
  ok('after a top-up A is offered a cumulative reservation (12 + 5 calls)', BigInt(oA2.reserved) === 17n * FEE, oA2.reserved);
  await send(payer, await reserveIxs(A, oA2), 'reserve A 2');
  await sleep(600);
  ok('  an old reserve message replayed moves nothing (refused on chain)', await refused(send(payer, await reserveIxs(A, oA), 'replay'), 'MeterBackwards'));
  const [ka2, ea2] = await admit(A, 30);
  ok('A admits the 5 topped-up calls, then tab_empty', ka2 === 5 && ea2 === 'tab_empty', `${ka2} ${ea2}`);
  const [kb2, eb2] = await admit(B, 1);
  ok('B, holding nothing unspent, admits none', kb2 === 0 && eb2 === 'tab_empty', `${kb2} ${eb2}`);
  const v = await (await fetch(A.url + '/meter/' + tabB58)).json();
  await send(payer, await settleIxs(A, v), 'settle A 2');
  c = await meterOnChain(A);
  ok('final settle: Tab.settled = deposit + top-up, A charged 17 fees', BigInt(c.tab.settled.toString()) === DEPOSIT + 5n * FEE && BigInt(c.mine.charged.toString()) === 17n * FEE);
  console.log(`tabs on chain: ${results.length} checks passed`);
} finally {
  for (const g of [A, B]) { g.clock.stop(); await g.gw.close(); await g.nlog.settled(); }
  await up.close();
  fs.rmSync(dir, { recursive: true, force: true });
}
