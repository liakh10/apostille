// Grade A boot path against a mock dstack guest agent (unix socket, SYNTHETIC TDX quotes from test/lib/quotes.mjs): the key is born in
// memory, the quote must carry report_data = sha256("APOSTILLE-NOTARY-1" || program_id || notary), the attestation lands next to the
// batches for witnesses, receipts carry grade A, and a quote for another key refuses to start the notary.
import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { fromEnv } from '../src/config.mjs';
import { testPqPem } from './lib/pq.mjs';
import { makeQuote } from './lib/quotes.mjs';
import { mockUpstream, mockRpc } from './lib/mocks.mjs';
import { tempDir, checkView } from './lib/harness.mjs';
import { notaryReportData, gradeOf, FLAG } from '../src/receipt.mjs';
import { b58decode, b58encode } from '../src/b58.mjs';

const PROGRAM = '3JxefZgJaz6XTuzcZ9qvBQbBnBDTVWsebvtgANr9cuym';

async function dstackMock(sock, { tamper = false } = {}) {
  const server = http.createServer((req, res) => {
    const chunks = [];
    req.on('data', c => chunks.push(c));
    req.on('end', () => {
      if (req.url !== '/GetQuote') { res.writeHead(404); return res.end(); }
      const { report_data } = JSON.parse(Buffer.concat(chunks));
      const rd = Buffer.from(report_data, 'hex');
      if (tamper) rd[0] ^= 1;
      const q = makeQuote(rd, { composeHash: 'af'.repeat(32) });
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ quote: q.quote.toString('hex'), event_log: JSON.stringify(q.events) }));
    });
  });
  await new Promise(r => server.listen(sock, r));
  const close = server.close.bind(server);
  server.close = () => { server.closeAllConnections(); close(); };
  return server;
}

test('Grade A: in-memory key bound to the quote, attestation published, receipts grade A', async () => {
  const dir = tempDir('gradea');
  const sock = path.join(dir, 'dstack.sock');
  const ds = await dstackMock(sock);
  const up = await mockUpstream();
  const rpc = await mockRpc({ startSlot: 9000 });
  const env = { APOSTILLE_GRADE: 'A', APOSTILLE_PQ_KEY: await testPqPem(), APOSTILLE_PROGRAM_ID: PROGRAM, APOSTILLE_DSTACK_SOCKET: sock, APOSTILLE_DATA: path.join(dir, 'data'), APOSTILLE_RPCS: rpc.url, APOSTILLE_OPEN: '1' };
  const gw = await fromEnv(env, { accessLog: () => {} });
  try {
    await gw.clock.start();
    const a = await gw.listen(0);
    const url = `http://127.0.0.1:${a.port}`;
    const nv = await (await fetch(url + '/notary')).json();
    assert.equal(nv.grade, 'A');
    assert.equal(nv.attestation.platform, 'TDX');
    assert.equal(nv.attestation.compose_hash, 'af'.repeat(32));
    assert.equal(nv.report_data, notaryReportData(b58decode(PROGRAM), b58decode(nv.notary)).toString('hex'));
    const att = path.join(dir, 'data', nv.notary, 'attestation');
    assert.equal(fs.readFileSync(path.join(att, 'platform'), 'utf8'), 'tdx');
    assert.equal(fs.readFileSync(path.join(att, 'quote.bin')).toString('hex'), nv.attestation.quote);
    assert.ok(JSON.parse(fs.readFileSync(path.join(att, 'event_log.json'))).length >= 3);
    // enclave/measure.mjs reads the registers and the compose hash from this view (the launch step that records dstack-os.json)
    const { readNotary, measurementOf } = await import('../../enclave/measure.mjs');
    const m = readNotary(nv, { events: JSON.parse(fs.readFileSync(path.join(att, 'event_log.json'))) });
    assert.equal(m.composeHash, 'af'.repeat(32));
    assert.equal(m.mrTd.toString('hex'), '11'.repeat(48));
    assert.match(measurementOf(m), /^[0-9a-f]{64}$/);
    assert.throws(() => readNotary({ ...nv, program_id: '11111111111111111111111111111111' }), /report_data/);
    // no key file anywhere: the Grade A key exists only in the process
    const walk = d => fs.readdirSync(d, { withFileTypes: true }).flatMap(e => (e.isDirectory() ? walk(path.join(d, e.name)) : [path.join(d, e.name)]));
    assert.ok(!walk(dir).some(f => /key|\.json$/.test(path.basename(f)) && !f.includes('event_log') && !f.includes('meter')));
  } finally { gw.clock.stop(); await gw.close(); ds.close(); await up.close(); await rpc.close(); }
});

test('Grade A refuses the lab upstream override and a quote that does not bind its key', async () => {
  const dir = tempDir('gradea2');
  const sock = path.join(dir, 'dstack.sock');
  const ds = await dstackMock(sock);
  const base = { APOSTILLE_GRADE: 'A', APOSTILLE_PQ_KEY: await testPqPem(), APOSTILLE_PROGRAM_ID: PROGRAM, APOSTILLE_DSTACK_SOCKET: sock, APOSTILLE_DATA: path.join(dir, 'data'), APOSTILLE_RPCS: 'http://127.0.0.1:9', APOSTILLE_DOMAIN: '11111111111111111111111111111111' };
  await assert.rejects(fromEnv({ ...base, APOSTILLE_LAB: '1', APOSTILLE_UPSTREAM_OVERRIDES: '{"anthropic":"http://127.0.0.1:1"}' }), /Grade B lab feature/);
  ds.close();
  const sock2 = path.join(dir, 'dstack2.sock');
  const bad = await dstackMock(sock2, { tamper: true });
  await assert.rejects(fromEnv({ ...base, APOSTILLE_DSTACK_SOCKET: sock2 }), /does not bind this notary key/);
  bad.close();
});

test('Grade A receipts carry grade bits 1 and verify', async () => {
  const ID = b58encode(Buffer.alloc(16, 1));
  const dir = tempDir('gradea3');
  const sock = path.join(dir, 'dstack.sock');
  const ds = await dstackMock(sock);
  const up = await mockUpstream();
  const rpc = await mockRpc({ startSlot: 9500 });
  // Grade A with the mock upstream: built from the parts (fromEnv refuses overrides in Grade A, by design)
  const { loadNotary } = await import('../src/notary.mjs');
  const { NotaryLog } = await import('../src/log.mjs');
  const { Clock } = await import('../src/clock.mjs');
  const { createGateway } = await import('../src/server.mjs');
  const notary = await loadNotary({ grade: 'A', programId: PROGRAM, domain: (await import('./lib/mocks.mjs')).TEST_GENESIS, dstackSocket: sock, pq: await (await import('./lib/pq.mjs')).testPq() });
  const log = new NotaryLog({ dir: path.join(dir, 'log'), notary });
  const clock = new Clock({ rpcs: [rpc.url], minAgree: 1, intervalMs: 50 });
  await clock.start();
  assert.throws(() => createGateway({ notary, log, clock, lab: true, open: true, overrides: { anthropic: up.url } }), /Grade B lab feature/);
  // seal directly through the log (the same path finalize() uses)
  const s = log.append({ provider_id: 1, endpoint_id: 1, model_requested: 'm', model_reported: 'm', request_commit: Buffer.alloc(32), response_commit: Buffer.alloc(32), usage_in: 1, usage_out: 1, provider_request_id_hash: Buffer.alloc(32), tls_spki_hash: Buffer.alloc(32), after_blockhash: clock.now().blockhash, after_slot: clock.now().slot, t_start_ms: 0, t_end_ms: 0, tab: Buffer.alloc(32), flags: FLAG.salted | (1 << 3) }, { id: ID, issueSlot: clock.now().slot });
  assert.equal(gradeOf(1 << 3 | FLAG.salted), 'A');
  await log.close();
  const v = await log.view(ID);
  checkView(v, PROGRAM);
  assert.equal(v.receipt.flags & (3 << 3), 1 << 3);
  assert.equal(s.index, 0);
  clock.stop(); ds.close(); await up.close(); await rpc.close();
});

test('no post-quantum key, no gateway; a key of another kind is refused too', async () => {
  const base = { APOSTILLE_GRADE: 'A', APOSTILLE_PROGRAM_ID: PROGRAM, APOSTILLE_RPCS: 'http://127.0.0.1:9', APOSTILLE_DOMAIN: '11111111111111111111111111111112' };
  await assert.rejects(fromEnv(base), /APOSTILLE_PQ_KEY is not set/);
  const { generateKeyPairSync } = await import('node:crypto');
  const ed = generateKeyPairSync('ed25519').privateKey.export({ type: 'pkcs8', format: 'pem' });
  await assert.rejects(fromEnv({ ...base, APOSTILLE_PQ_KEY: ed }), /not SLH-DSA-SHA2-128s/);
});
