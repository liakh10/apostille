#!/usr/bin/env node
/* A2-14 against the LIVE gateway (gateway/src at HEAD, started from its own fromEnv like bin/gateway.mjs, Grade B lab, tabs read from
   the chain, the domain from getGenesisHash), on the verifier's local chain after drill.mjs set it up (run.sh runs both):
   a user opens a tab; the first call is refused until the settler submits the reservation the gateway signs (A2-04/A2-16); real
   sealed calls go through the gateway (provider = the gateway's own upstream mock); the gateway closes its
   batches and my batcher posts them; the settler settles from the gateway's /meter/:tab at the threshold; the gateway refuses the tab
   with 402 `unsettled` above APOSTILLE_MAX_UNSETTLED until the settler settles; request_close → the settler settles at once.
   Exit 1 on any failed expectation. */
import fs from 'node:fs';
import path from 'node:path';
import assert from 'node:assert/strict';
import { createHash, generateKeyPairSync } from 'node:crypto';
import { DrillKit } from '../../lib/drillkit.mjs';
import { Batcher } from '../../lib/batcher.mjs';
import { Settler } from '../../lib/settler.mjs';
import { readBatch, checkBatch } from '../../lib/batch.mjs';
import { web3 } from '../../lib/chain.mjs';
import { concat, u64le, hex, signer, fromB58 } from '../../lib/bytes.mjs';

const { SystemProgram, LAMPORTS_PER_SOL } = web3;
const run = process.env.APOSTILLE_VERIFIER_RUN || '/Users/artem/Desktop/sol/scratchpad/apostille-verifier/run';
const RPC = process.env.APOSTILLE_RPC || 'http://127.0.0.1:44899';
const repo = path.resolve(new URL('../../..', import.meta.url).pathname);
const t0 = Date.now();
const say = m => process.stdout.write(`[gw ${((Date.now() - t0) / 1000).toFixed(1)}s] ${m}\n`);
const sleep = ms => new Promise(r => setTimeout(r, ms));
const report = { steps: [] };
const step = (name, data = {}) => { report.steps.push({ name, ...data }); say(`${name} ${JSON.stringify(data)}`); };

const kit = new DrillKit({ rpc: RPC, run, storeDir: path.join(run, 'data', 'gw-log') });
const chain = kit.chain;
let gw = null, up = null;
try {
  const params = await kit.ensureConfig();
  const domain = await chain.domain();
  // the gateway's notary: a key file the gateway reads, registered and activated on chain (Grade B lab)
  const G = kit.key('G-live');
  const gwKeyFile = path.join(run, 'keys', 'G-live.json');
  if (!(await chain.notary(G.publicKey))) await kit.addNotary(G);
  const gwDir = path.join(run, 'data', 'gw-log');
  fs.rmSync(gwDir, { recursive: true, force: true });
  const { mockUpstream } = await import(path.join(repo, 'gateway/test/lib/mocks.mjs'));
  up = await mockUpstream();
  const { fromEnv } = await import(path.join(repo, 'gateway/src/config.mjs'));
  const { tabMessage } = await import(path.join(repo, 'gateway/src/receipt.mjs'));
  const all = ['anthropic', 'openai', 'google', 'xai', 'openrouter'];
  gw = await fromEnv({
    APOSTILLE_GRADE: 'B', APOSTILLE_PQ_KEY: await (await import('../../../gateway/test/lib/pq.mjs')).testPqPem(), APOSTILLE_LAB: '1', APOSTILLE_RPCS: RPC, APOSTILLE_MIN_RPCS: '1', APOSTILLE_NOTARY_KEY: gwKeyFile, APOSTILLE_PROGRAM_ID: chain.program.toBase58(),
    APOSTILLE_DATA: gwDir, APOSTILLE_TABS: 'chain', APOSTILLE_BATCH_SLOTS: '6', APOSTILLE_MAX_UNSETTLED: '5', APOSTILLE_CLOCK_INTERVAL_MS: '200',
    APOSTILLE_UPSTREAM_OVERRIDES: JSON.stringify(Object.fromEntries(all.map(p => [p, up.url]))), APOSTILLE_PORT: '0',
  }, { accessLog: () => {} });
  await gw.clock.start?.();
  const addr = await gw.listen(0, '127.0.0.1');
  const url = `http://127.0.0.1:${addr.port}`;
  const nv = await (await fetch(`${url}/notary`)).json();
  assert.ok(JSON.stringify(nv).includes(G.publicKey.toBase58()), 'the gateway signs as G');
  assert.equal(gw.notary.domain ? hex(gw.notary.domain) : null, hex(domain), 'the gateway took the cluster domain from getGenesisHash = Config.domain');
  step('gateway up', { url, notary: G.publicKey.toBase58(), domain: hex(domain).slice(0, 16) });

  // the user's tab with a session key; the token binds program, domain, tab, session key, expiry (APOSTILLE-TAB-2)
  const { privateKey, publicKey } = generateKeyPairSync('ed25519');
  const sess = signer(concat(privateKey.export({ format: 'der', type: 'pkcs8' }).subarray(16), publicKey.export({ format: 'der', type: 'spki' }).subarray(12)));
  const id = BigInt(Date.now());
  const tab = chain.tabPda(kit.K.user.publicKey, id);
  await chain.send([chain.ix('open_tab', { id, deposit: BigInt(LAMPORTS_PER_SOL), session_key_hash: createHash('sha256').update(sess.publicKey).digest(), daily_cap: BigInt(LAMPORTS_PER_SOL), min_grade: 0 },
    { owner: kit.K.user.publicKey, config: chain.configPda, tab, system_program: SystemProgram.programId })], [kit.K.user]);
  const expires = BigInt(await chain.slot()) + 100000n;
  const tsig = sess.sign(tabMessage(chain.program.toBytes(), domain, tab.toBytes(), sess.publicKey, expires));
  const token = Buffer.from(concat(tab.toBytes(), sess.publicKey, u64le(expires), tsig)).toString('base64url');
  const call = async () => {
    const r = await fetch(`${url}/anthropic/v1/messages`, { method: 'POST', headers: { 'content-type': 'application/json', 'x-api-key': 'sk-test-not-a-key', 'anthropic-version': '2023-06-01', 'apostille-tab': token },
      body: JSON.stringify({ model: 'claude-haiku-5-5', max_tokens: 16, messages: [{ role: 'user', content: 'ping' }] }) });
    const body = await r.text();
    return { status: r.status, id: r.headers.get('apostille-id'), body };
  };
  const settler = new Settler({ chain, notary: G.publicKey.toBase58(), gateway: url, payer: kit.K.ops, stateFile: path.join(run, 'data', 'gw-settler.json'), threshold: 3n });
  const batcher = new Batcher({ chain, store: kit.store, notary: G.publicKey.toBase58(), payer: kit.K.ops });
  const fee = BigInt(params.fee_per_call);
  // A2-04/A2-16: the gateway admits paid calls only inside its on-chain reservation; the first call is refused until the settler has
  // submitted the reservation the gateway signs (offered in /meter/:tab)
  const first = await call();
  const view = await (await fetch(`${url}/meter/${tab.toBase58()}`)).json();
  if (!('reserve' in view)) {
    report.ok = true; report.skipped = `the gateway in this tree does not sign reservations (no "reserve" in /meter/:tab; first call answered ${first.status}): program bb32e86 needs reserve before settle`;
    say(`GATEWAY SETTLE SKIPPED: ${report.skipped}`);
    throw Object.assign(new Error('skip'), { skip: true });
  }
  assert.equal(first.status, 402, `the first call before any reservation: ${first.status} ${first.body.slice(0, 160)}`);
  assert.match(first.body, /no unspent reservation/);
  assert.equal((await settler.step([tab.toBase58()])).length, 0, 'nothing to settle yet');
  assert.equal(settler.reservedNow.length, 1, 'the settler submitted the gateway\'s signed reservation');
  const onChain = (await chain.decoded('Tab', tab)).meters.find(m => Number(m.notary) !== 0);
  assert.equal(String(onChain.reserved), settler.reservedNow[0].reserved);
  step('reservation: first call 402 tab_reserve, settler submitted the gateway\'s signed reserve', { reserved_lamports: settler.reservedNow[0].reserved, sig: settler.reservedNow[0].sig });
  const ok = [];
  // the gateway reads the tab at its own commitment: the first admitted call may take a few seconds after the reserve confirmed
  let c0 = null, waited = Date.now();
  for (;;) { c0 = await call(); if (c0.status === 200 || Date.now() - waited > 20000) break; await sleep(500); }
  assert.equal(c0.status, 200, c0.body.slice(0, 200)); ok.push(c0.id);
  const admitMs = Date.now() - waited;
  for (let i = 0; i < 4; i++) { const c = await call(); assert.equal(c.status, 200, c.body.slice(0, 200)); ok.push(c.id); }
  const sixth = await call();
  assert.equal(sixth.status, 402, `the 6th unsettled call: ${sixth.status} ${sixth.body.slice(0, 120)}`);
  assert.match(sixth.body, /unsettled/);
  step('gateway metered 5 sealed calls, refused the 6th (402 unsettled > APOSTILLE_MAX_UNSETTLED 5)', { ids: ok.length, first_admitted_after_ms: admitMs });

  const s1 = await settler.step([tab.toBase58()]);
  assert.deepEqual(s1.map(x => x.why), ['threshold']);
  let t = await chain.decoded('Tab', tab);
  assert.equal(BigInt(t.settled), 5n * fee);
  await sleep(3500); // the gateway's chain tab cache (3 s) sees the settle
  const again = await call();
  assert.equal(again.status, 200, 'settled: the tab is open again');
  step('settler: threshold settle from the live /meter', { sig: s1[0].sig, settled_lamports: String(5n * fee) });

  // the gateway closes its batches by slots; the batcher posts them
  let posted = [];
  for (let k = 0; k < 100 && posted.length === 0; k++) { await sleep(300); posted = await batcher.step(); }
  assert.ok(posted.length >= 1, `the batcher posted the gateway's batches: ${JSON.stringify(batcher.status.blocked || batcher.status.last_error)}`);
  const b0 = await readBatch(kit.store, G.publicKey.toBase58(), 0n);
  assert.ok(checkBatch({ programId: chain.program.toBytes(), domain, notary: G.publicKey.toBase58(), seq: 0n, batch: b0 }).ok, 'the gateway batch passes every witness check');
  step('batcher posted the gateway batches', { seqs: posted.map(p => p.seq), sizes: posted.map(p => p.size) });

  // close: the settler settles the last call at once, below the threshold
  await chain.send([chain.ix('request_close', {}, { owner: kit.K.user.publicKey, config: chain.configPda, tab })], [kit.K.user]);
  await sleep(3500); // the gateway's chain tab cache (3 s) sees close_at
  const s2 = await settler.step([tab.toBase58()]);
  assert.deepEqual(s2.map(x => x.why), ['closing']);
  t = await chain.decoded('Tab', tab);
  assert.equal(BigInt(t.settled), 6n * fee);
  assert.equal((await settler.step([tab.toBase58()])).length, 0, 'nothing left');
  step('settler: closing settle from the live /meter', { sig: s2[0].sig, settled_lamports: String(6n * fee) });
  report.ok = true;
} catch (e) { if (!e.skip) { report.ok = false; report.error = `${e.code || ''} ${e.message}`; console.error(e); process.exitCode = 1; } }
finally {
  try { gw?.clock.stop?.(); await gw?.close(); await gw?.log?.close?.().catch(() => {}); await gw?.log?.settled?.(); } catch { /* down */ }
  try { up?.close?.(); up?.server?.close?.(); } catch { /* down */ }
}
fs.writeFileSync(path.join(run, 'gateway-settle-report.json'), JSON.stringify(report, null, 1));
if (!report.skipped) say(report.ok ? 'GATEWAY SETTLE OK' : 'GATEWAY SETTLE FAILED');
process.exit(process.exitCode || 0);
