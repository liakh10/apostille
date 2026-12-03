// Audit A2-24 and A2-23 / fuzz FZ-18 at the gateway: the notary's own status on chain is asked on every sealed call (the source re-reads
// it every few seconds): faulted, retired, proposed or unreadable means 503, nothing upstream, no payment looked at. Backpressure: when
// the oldest leaf not yet on chain is over lagSoft slots old, calls that settle nothing on chain (open, x402, holder-exempt) wait;
// over lagHard every call does; it lifts when the chain's next_seq catches up.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import crypto from 'node:crypto';
import { mockUpstream, mockRpc } from './lib/mocks.mjs';
import { startGateway, waitFor } from './lib/harness.mjs';
import { rawPublicKey, sign, sha256, tabMessage } from '../src/receipt.mjs';
import { b58encode, b64u } from '../src/b58.mjs';
import { ChainTabSource, findProgramAddress } from '../src/chain.mjs';

const BODY = JSON.stringify({ model: 'claude-haiku-5-5', max_tokens: 8, messages: [{ role: 'user', content: 'hi' }] });
const post = (url, h = {}) => fetch(url + '/v1/messages', { method: 'POST', headers: { 'content-type': 'application/json', ...h }, body: BODY });

test('A2-24: a notary that is not active on chain seals nothing and takes no payment', async () => {
  const up = await mockUpstream();
  const rpc = await mockRpc({ startSlot: 1000 });
  const st = { status: 1, index: 0, nextSeq: 0n, maxMergeSlots: 600n };
  let fail = false;
  const paySeen = [];
  const payments = { challenge: () => ({ x402Version: 1 }), authorize: async h => { paySeen.push(h); return { settled: false }; }, release: () => {}, charge: async () => {} };
  const g = await startGateway({ upstreamUrl: up.url, rpcUrls: [rpc.url], open: true, payments, gwOpts: { notaryState: async () => { if (fail) throw Error('rpc down'); return st.status === null ? null : st; } } });
  try {
    assert.equal((await post(g.url)).status, 200);
    for (const [status, word] of [[3, 'faulted'], [2, 'retired'], [0, 'proposed'], [null, 'not registered']]) {
      st.status = status;
      const before = up.seen.length;
      const r = await post(g.url, { 'x-payment': 'aGVsbG8=' });
      assert.equal(r.status, 503, word);
      assert.equal(r.headers.get('apostille-error'), 'notary_inactive');
      assert.match((await r.json()).error.message, new RegExp(word));
      assert.equal(up.seen.length, before, 'nothing went upstream');
    }
    assert.equal(paySeen.length, 0, 'no payment was even looked at');
    st.status = 1; fail = true;
    const r = await post(g.url);
    assert.equal(r.headers.get('apostille-error'), 'notary_status', 'an unreadable status fails closed');
    fail = false;
    assert.equal((await post(g.url)).status, 200);
    const h = await (await fetch(g.url + '/healthz')).json();
    assert.equal(h.chain.status, 'active');
    // unsealed helper routes do not need the notary
    st.status = 3;
    assert.equal((await fetch(g.url + '/v1/models')).status, 200);
  } finally { await g.stop(); await up.close(); await rpc.close(); }
});

test('A2-24: ChainTabSource re-reads the Notary account (status, next_seq) and keeps a failed read only for a bounded time', async () => {
  const program = crypto.createHash('sha256').update('prog').digest();
  const notary = Buffer.alloc(32, 3);
  const disc = crypto.createHash('sha256').update('account:Notary').digest().subarray(0, 8);
  const acct = (status, nextSeq) => { const b = Buffer.alloc(468); disc.copy(b, 0); notary.copy(b, 8); b.writeUInt16LE(7, 40); b[42] = 0; b[43] = status; b.writeBigUInt64LE(BigInt(nextSeq), 228); b.writeBigUInt64LE(600n, 248); return b; };
  let cur = acct(1, 5), down = false, reads = 0;
  const [addr] = findProgramAddress([Buffer.from('notary'), notary], program);
  const fetchImpl = async (url, o) => {
    reads++;
    if (down) throw Error('down');
    const j = JSON.parse(o.body);
    assert.equal(j.params[0], b58encode(addr));
    return { json: async () => ({ result: { value: { data: [cur.toString('base64'), 'base64'], owner: b58encode(program), lamports: 1 } } }) };
  };
  const src = new ChainTabSource({ rpc: 'http://x', programId: program, statusTtlMs: 30, statusMaxAgeMs: 150, fetchImpl });
  assert.equal(await src.notaryIndex(notary), 7);
  assert.equal((await src.notaryState(notary)).nextSeq, 5n);
  assert.equal(reads, 1, 'cached inside the ttl');
  cur = acct(3, 6); // faulted
  await new Promise(r => setTimeout(r, 40));
  assert.equal(await src.notaryIndex(notary), null, 'the fault is seen on the next read, not never');
  assert.equal((await src.notaryState(notary)).status, 3);
  down = true;
  await new Promise(r => setTimeout(r, 40));
  assert.equal((await src.notaryState(notary)).status, 3, 'a failed read keeps the last answer for a while');
  await new Promise(r => setTimeout(r, 160));
  await assert.rejects(src.notaryState(notary), /down/, 'then it throws: callers fail closed');
});

test('A2-23 / FZ-18: backpressure on posting lag (unpaid traffic first, then everything), lifted when the chain catches up', async () => {
  const up = await mockUpstream();
  const rpc = await mockRpc({ startSlot: 2000 });
  const st = { status: 1, index: 0, nextSeq: 0n, maxMergeSlots: 600n };
  const g = await startGateway({ upstreamUrl: up.url, rpcUrls: [rpc.url], open: true, batchSlots: 150, gwOpts: { notaryState: async () => st, lagSoftSlots: 300, lagHardSlots: 450 } });
  try {
    // a paid tab and a holder-exempt tab (lab file tabs)
    const mkTab = extra => {
      const k = crypto.generateKeyPairSync('ed25519').privateKey, sp = rawPublicKey(k), tab = crypto.randomBytes(32);
      const e = Buffer.alloc(8); e.writeBigUInt64LE(900_000n);
      return { b58: b58encode(tab), token: b64u(Buffer.concat([tab, sp, e, sign(k, tabMessage(g.notary.programId, g.notary.domain, tab, sp, 900_000n))])), entry: { session_key_hash: sha256(sp).toString('hex'), deposit: '10000000', settled: '0', fee: '50000', daily_cap: '10000000', opened_slot: '5', ...extra } };
    };
    const paid = mkTab({}), exempt = mkTab({ holder: { until_slot: '900000', day: '0', used_today: 0 } });
    fs.writeFileSync(g.tabsFile, JSON.stringify({ [paid.b58]: paid.entry, [exempt.b58]: exempt.entry }));
    const slotTo = async s => { rpc.setSlot(s); await waitFor(() => g.clock.last.slot === BigInt(s)); };
    assert.equal((await post(g.url)).status, 200, 'first leaf at slot 2000: batch 0 waits to be posted');
    await slotTo(2290);
    assert.equal((await post(g.url)).status, 200, 'lag 290: under the soft limit');
    await slotTo(2310);
    const before = up.seen.length;
    let r = await post(g.url);
    assert.equal(r.status, 503);
    assert.equal(r.headers.get('apostille-error'), 'posting_lag');
    assert.ok(Number(r.headers.get('retry-after')) > 0);
    r = await post(g.url, { 'x-payment': 'aGVsbG8=' });
    assert.equal(r.headers.get('apostille-error'), 'posting_lag', 'x402 waits too (it settles nothing on chain)');
    r = await post(g.url, { 'apostille-tab': exempt.token });
    assert.equal(r.headers.get('apostille-error'), 'posting_lag', 'holder-exempt calls wait');
    assert.equal(up.seen.length, before);
    assert.equal((await post(g.url, { 'apostille-tab': paid.token })).status, 200, 'a paid tab call still passes');
    const m = await (await fetch(g.url + '/meter/' + exempt.b58)).json();
    assert.equal(m.exempt_calls, '0', 'the refused exempt call was not counted');
    const h = await (await fetch(g.url + '/healthz')).json();
    assert.ok(Number(h.chain.posting_lag_slots) >= 310 && Number(h.chain.waiting_batches) >= 1);
    await slotTo(2460);
    r = await post(g.url, { 'apostille-tab': paid.token });
    assert.equal(r.status, 503, 'over the hard limit nothing is sealed: its promise could not be kept');
    assert.equal(r.headers.get('apostille-error'), 'posting_lag');
    // the batcher posts everything that was closed: the chain expects the next seq
    await g.log.settled();
    st.nextSeq = g.log.nextSeq;
    assert.equal((await post(g.url)).status, 200, 'caught up: open traffic flows again');
    assert.equal((await post(g.url, { 'apostille-tab': exempt.token })).status, 200);
  } finally { await g.stop(); await up.close(); await rpc.close(); }
});
