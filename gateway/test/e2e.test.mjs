// End to end through the gateway against the mock upstream and mock RPC: every provider route, buffered and streamed, byte-identical
// bodies, receipts that verify from their bytes, batches that close with a signed head and inclusion proofs, fail-closed paths, tabs.
import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { mockUpstream, mockRpc } from './lib/mocks.mjs';
import { startGateway, checkView, waitFor } from './lib/harness.mjs';
import * as canon from '../src/canon.mjs';
import { parseStrict } from '../src/json.mjs';
import { SseParser } from '../src/sse.mjs';
import { FLAG, sha256, rawPublicKey, sign, tabMessage, decodeReceipt, verify } from '../src/receipt.mjs';
import { b58encode, b64u } from '../src/b58.mjs';
import { resolve as resolveRoute } from '../src/providers.mjs';

/** Raw HTTP request that also returns trailers. */
export function req(url, { method = 'POST', headers = {}, body } = {}) {
  return new Promise((resolve, reject) => {
    const u = new URL(url);
    const data = body === undefined ? undefined : Buffer.from(typeof body === 'string' ? body : JSON.stringify(body));
    const r = http.request({ host: u.hostname, port: u.port, path: u.pathname + u.search, method, agent: false, headers: { ...(data ? { 'content-type': 'application/json', 'content-length': data.length } : {}), ...headers } }, res => {
      const chunks = [];
      res.on('data', c => chunks.push(c));
      res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, trailers: res.trailers, body: Buffer.concat(chunks) }));
      res.on('error', reject);
    });
    r.on('error', reject);
    r.end(data);
  });
}

const CASES = [
  // [name, path, body, stream]
  ['anthropic messages', '/v1/messages', { model: 'claude-haiku-5-5', max_tokens: 64, messages: [{ role: 'user', content: 'hi' }] }],
  ['anthropic messages (prefixed)', '/anthropic/v1/messages', { model: 'claude-haiku-5-5', max_tokens: 64, messages: [{ role: 'user', content: 'hi' }] }],
  ['anthropic openai-compatible', '/anthropic/v1/chat/completions', { model: 'claude-haiku-5-5', max_tokens: 64, messages: [{ role: 'user', content: 'hi' }] }],
  ['openai chat', '/openai/v1/chat/completions', { model: 'gpt-test-mini', messages: [{ role: 'user', content: 'hi' }] }],
  ['openai responses', '/openai/v1/responses', { model: 'gpt-test-mini', input: 'hi' }],
  ['google native', '/google/v1beta/models/gemini-test-flash:generateContent', { contents: [{ role: 'user', parts: [{ text: 'hi' }] }] }],
  ['google openai-compatible', '/google/v1beta/openai/chat/completions', { model: 'gemini-test-flash', messages: [{ role: 'user', content: 'hi' }] }],
  ['xai chat', '/xai/v1/chat/completions', { model: 'grok-test', messages: [{ role: 'user', content: 'hi' }] }],
  ['xai responses', '/xai/v1/responses', { model: 'grok-test', input: 'hi' }],
  ['openrouter chat', '/openrouter/v1/chat/completions', { model: 'mock/model-a', messages: [{ role: 'user', content: 'hi' }] }],
];

let up, rpc, g;
test.before(async () => {
  up = await mockUpstream();
  rpc = await mockRpc({ startSlot: 1000 });
  g = await startGateway({ upstreamUrl: up.url, rpcUrls: [rpc.url] });
});
test.after(async () => { await g.stop(); await up.close(); await rpc.close(); });

function streamedPath(p) { return p.includes(':generateContent') ? p.replace(':generateContent', ':streamGenerateContent') + '?alt=sse' : p; }
function withStream(p, body) { return p.includes(':generateContent') ? body : { ...body, stream: true }; }

for (const [name, p, body] of CASES) {
  for (const stream of [false, true]) {
    test(`${name} ${stream ? 'streamed' : 'buffered'}: identical bytes, receipt verifies`, async () => {
      const path_ = stream ? streamedPath(p) : p;
      const b = stream ? withStream(p, body) : body;
      const u0 = new URL(g.url + path_);
      const rt0 = resolveRoute('POST', u0.pathname);
      const direct = await req(up.url + rt0.upstreamPath + u0.search, { body: b, headers: { 'x-api-key': 'k' } });
      const r = await req(g.url + path_, { body: b, headers: { 'x-api-key': 'test-key-not-real', 'anthropic-version': '2023-06-01' } });
      assert.equal(r.status, 200, r.body.toString());
      assert.deepEqual(r.body, direct.body, 'body bytes are the provider bytes');
      const id = r.headers['apostille-id'];
      assert.match(id, /^[1-9A-HJ-NP-Za-km-z]{16,24}$/);
      assert.equal(r.headers['apostille-grade'], 'B');
      const salt = Buffer.from(r.headers['apostille-salt'], 'hex');
      const seal = stream ? r.trailers : r.headers;
      assert.equal(r.headers['apostille-sealed'], stream ? 'pending' : 'yes', 'AP-29: a stream is not called sealed up front');
      if (stream) assert.equal(r.trailers['apostille-status'], 'sealed');
      assert.equal(seal['apostille-leaf']?.length, 64, 'leaf in ' + (stream ? 'trailers' : 'headers'));
      const v = await (await fetch(g.url + '/r/' + id)).json();
      const rc = checkView(v);
      assert.match(v.response_commit_covers, stream ? /assembled/ : /as received/);
      assert.equal(v.leaf, seal['apostille-leaf']);
      assert.equal(v.promise_sig, seal['apostille-promise']);
      // the caller recomputes both commits from what it sent and what it got
      const route = rt0;
      const model = canon.modelRequested(route, b);
      const reqEnv = canon.requestEnvelope({ provider: route.provider, endpoint: route.endpoint, model, headers: { 'anthropic-version': '2023-06-01' }, query: new URL(g.url + path_).search, body: b });
      assert.equal(canon.requestCommit(salt, reqEnv).toString('hex'), rc.request_commit.toString('hex'));
      let env;
      if (stream) {
        const a = canon.assembler(route.endpoint);
        const sp = new SseParser(e => a.event(e)); sp.push(r.body); sp.end();
        env = canon.responseEnvelopeStream(200, a.finish());
      } else env = canon.responseEnvelopeBuffered(200, r.body);
      assert.equal(canon.responseCommit(salt, env).toString('hex'), rc.response_commit.toString('hex'));
      assert.equal(rc.model_requested, model);
      assert.ok(rc.model_reported.length > 0);
      assert.ok(rc.usage_in > 0 && rc.usage_out > 0);
      assert.equal(!!(rc.flags & FLAG.streamed), stream);
      assert.ok(rc.flags & FLAG.salted);
      assert.equal(rc.flags & FLAG.upstreamError, 0);
      assert.equal(rc.after_slot, String(rpc.getSlot()));
      if (route.provider === 'openrouter') assert.equal(rc.model_reported, 'mock/model-a@MockProvider');
    });
  }
}

test('Google stream without alt=sse (JSON array) is assembled too', async () => {
  const r = await req(g.url + '/google/v1beta/models/gemini-test-flash:streamGenerateContent', { body: { contents: [] } });
  assert.equal(r.status, 200);
  const v = await (await fetch(g.url + '/r/' + r.headers['apostille-id'])).json();
  const rc = checkView(v);
  assert.equal(rc.usage_out, 4);
  assert.equal(rc.model_reported, 'gemini-test-flash');
});

test('batch closes after batch_slots: signed head, inclusion proofs, files on disk', async () => {
  const r = await req(g.url + '/v1/messages', { body: CASES[0][2] });
  const id = r.headers['apostille-id'];
  rpc.setSlot(rpc.getSlot() + 200);
  const v = await waitFor(async () => { const x = await (await fetch(g.url + '/r/' + id)).json(); return x.status === 'closed' && x; });
  checkView(v);
  assert.ok(v.proof.size >= 2);
  const d = path.join(g.dir, 'log', g.notary.pubB58, v.seq);
  const leaves = fs.readFileSync(path.join(d, 'leaves.bin'));
  assert.equal(leaves.length, 32 * v.proof.size);
  assert.equal(fs.readFileSync(path.join(d, 'promises.bin')).length, 64 * v.proof.size);
  assert.ok(fs.existsSync(path.join(d, 'head.json')));
  // the next call opens the next batch
  const r2 = await req(g.url + '/v1/messages', { body: CASES[0][2] });
  const v2 = await (await fetch(g.url + '/r/' + r2.headers['apostille-id'])).json();
  assert.equal(BigInt(v2.seq), BigInt(v.seq) + 1n);
  assert.equal(v2.index, 0);
});

test('fail closed: stale clock refuses before any upstream byte', async () => {
  const before = up.seen.length;
  rpc.state.down = true;
  g.clock.last.at = 0; // age the reading
  const r = await req(g.url + '/v1/messages', { body: CASES[0][2] });
  assert.equal(r.status, 503);
  assert.equal(r.headers['apostille-error'], 'clock_stale');
  assert.equal(JSON.parse(r.body).type, 'error');
  assert.equal(up.seen.length, before);
  // the passthrough header sends it unsealed, explicitly
  const p = await req(g.url + '/v1/messages', { body: CASES[0][2], headers: { 'apostille-passthrough': '1' } });
  assert.equal(p.status, 200);
  assert.equal(p.headers['apostille-sealed'], 'no');
  assert.equal(p.headers['apostille-id'], undefined);
  rpc.state.down = false;
  await waitFor(() => { try { g.clock.now(); return true; } catch { return false; } });
});

test('strict JSON: duplicate keys and oversized integers are refused, nothing goes upstream', async () => {
  const before = up.seen.length;
  const r = await req(g.url + '/v1/messages', { body: '{"model":"claude-haiku-5-5","model":"other","max_tokens":5,"messages":[]}' });
  assert.equal(r.status, 400);
  assert.match(JSON.parse(r.body).error.message, /duplicate key/);
  const r2 = await req(g.url + '/openai/v1/chat/completions', { body: '{"model":"x","seed":12345678901234567890,"messages":[]}' });
  assert.equal(r2.status, 400);
  assert.equal(JSON.parse(r2.body).error.code, 'strict_json');
  assert.equal(up.seen.length, before);
});

test('upstream errors are sealed with the upstream_error flag; a cut stream is sealed incomplete', async () => {
  const r = await req(g.url + '/v1/messages', { body: CASES[0][2], headers: { 'x-mock': 'status429' } });
  assert.equal(r.status, 429);
  let rc = checkView(await (await fetch(g.url + '/r/' + r.headers['apostille-id'])).json());
  assert.ok(rc.flags & FLAG.upstreamError);
  const h = await req(g.url + '/v1/messages', { body: CASES[0][2], headers: { 'x-mock': 'html502' } });
  assert.equal(h.status, 502);
  assert.equal(h.body.toString(), '<html>bad gateway</html>');
  rc = checkView(await (await fetch(g.url + '/r/' + h.headers['apostille-id'])).json());
  const env = canon.responseEnvelopeBuffered(502, h.body);
  assert.ok(env.body_b64);
  assert.equal(canon.responseCommit(Buffer.from(h.headers['apostille-salt'], 'hex'), env).toString('hex'), rc.response_commit.toString('hex'));
  const c = await new Promise(resolve => {
    const data = Buffer.from(JSON.stringify({ ...CASES[0][2], stream: true }));
    const u = new URL(g.url);
    const r = http.request({ host: u.hostname, port: u.port, path: '/v1/messages', method: 'POST', agent: false, headers: { 'content-type': 'application/json', 'content-length': data.length, 'x-mock': 'cut' } }, res => {
      res.on('data', () => {});
      res.on('end', () => resolve({ headers: res.headers, cut: false }));
      res.on('error', () => resolve({ headers: res.headers, cut: true }));
      res.on('aborted', () => resolve({ headers: res.headers, cut: true }));
    });
    r.on('error', () => resolve({ cut: true }));
    r.end(data);
  });
  assert.equal(c.cut, true, 'the caller sees the upstream cut');
  const v = await waitFor(async () => { const x = await fetch(g.url + '/r/' + c.headers['apostille-id']); return x.status === 200 && x.json(); });
  rc = checkView(v);
  assert.ok(rc.flags & FLAG.upstreamError);
  const e = await req(g.url + '/v1/messages', { body: { ...CASES[0][2], stream: true }, headers: { 'x-mock': 'error' } });
  rc = checkView(await (await fetch(g.url + '/r/' + e.headers['apostille-id'])).json());
  assert.ok(rc.flags & FLAG.upstreamError);
});

test('gzip answers pass through compressed; the commit covers the decoded JSON', async () => {
  const r = await req(g.url + '/v1/messages', { body: CASES[0][2], headers: { 'x-mock': 'gzip' } });
  assert.equal(r.headers['content-encoding'], 'gzip');
  const rc = checkView(await (await fetch(g.url + '/r/' + r.headers['apostille-id'])).json());
  const zlib = await import('node:zlib');
  const env = canon.responseEnvelopeBuffered(200, zlib.gunzipSync(r.body));
  assert.ok(env.body);
  assert.equal(canon.responseCommit(Buffer.from(r.headers['apostille-salt'], 'hex'), env).toString('hex'), rc.response_commit.toString('hex'));
});

test('caller salt, publish flag, unsealed helper routes, 404 for unknown routes', async () => {
  const salt = crypto.randomBytes(32).toString('hex');
  const r = await req(g.url + '/v1/messages', { body: CASES[0][2], headers: { 'apostille-salt': salt, 'apostille-publish': '1' } });
  assert.equal(r.headers['apostille-salt'], salt);
  const v = await (await fetch(g.url + '/r/' + r.headers['apostille-id'])).json();
  const rc = checkView(v);
  assert.ok(rc.flags & FLAG.published);
  const pub = fs.readFileSync(path.join(g.dir, 'log', g.notary.pubB58, v.seq, 'published.jsonl'), 'utf8');
  assert.ok(pub.includes(salt));
  const bad = await req(g.url + '/v1/messages', { body: CASES[0][2], headers: { 'apostille-salt': 'zz' } });
  assert.equal(bad.status, 400);
  const m = await req(g.url + '/v1/models', { method: 'GET' });
  assert.equal(m.status, 200);
  assert.equal(m.headers['apostille-sealed'], 'no');
  const n = await req(g.url + '/openai/v1/files', { body: {} });
  assert.equal(n.status, 404);
  const h = await (await fetch(g.url + '/healthz')).json();
  assert.equal(h.grade, 'B');
  const nv = await (await fetch(g.url + '/notary')).json();
  assert.match(nv.label, /Grade B/);
});

test('tabs: token required when not open, fee metered into the chain, daily cap, holder exemption', async () => {
  const up2 = await mockUpstream();
  const rpc2 = await mockRpc({ startSlot: 5000 });
  const t = await startGateway({ upstreamUrl: up2.url, rpcUrls: [rpc2.url], open: false });
  try {
    const { privateKey } = crypto.generateKeyPairSync('ed25519');
    const sp = rawPublicKey(privateKey);
    const tab = crypto.randomBytes(32);
    const tabB58 = b58encode(tab);
    const token = exp => { const e = Buffer.alloc(8); e.writeBigUInt64LE(exp); return b64u(Buffer.concat([tab, sp, e, sign(privateKey, tabMessage(g.notary.programId, g.notary.domain, tab, sp, exp))])); };
    fs.writeFileSync(t.tabsFile, JSON.stringify({ [tabB58]: { session_key_hash: sha256(sp).toString('hex'), deposit: '1000000', settled: '0', fee: '50000', daily_cap: '100000', opened_slot: '4000' } }));
    const body = CASES[0][2];
    let r = await req(t.url + '/v1/messages', { body });
    assert.equal(r.status, 401);
    // AP-28: unsealed traffic (passthrough or helper routes) is no open relay either
    const before = up2.seen.length;
    r = await req(t.url + '/v1/messages', { body, headers: { 'apostille-passthrough': '1' } });
    assert.equal(r.status, 402);
    r = await req(t.url + '/v1/models', { method: 'GET' });
    assert.equal(r.status, 402);
    assert.equal(up2.seen.length, before);
    r = await req(t.url + '/t/' + token(9000n) + '/v1/models', { method: 'GET' });
    assert.equal(r.status, 200);
    assert.equal(r.headers['apostille-sealed'], 'no');
    assert.equal((await (await fetch(t.url + '/healthz')).json()).ok, true);
    r = await req(t.url + '/v1/messages', { body, headers: { 'apostille-tab': token(4000n) } });
    assert.equal(r.status, 401, 'expired');
    r = await req(t.url + '/v1/messages', { body, headers: { 'apostille-tab': token(9000n) } });
    assert.equal(r.status, 200);
    let rc = checkView(await (await fetch(t.url + '/r/' + r.headers['apostille-id'])).json());
    assert.deepEqual(rc.tab, tab);
    assert.equal(rc.flags & FLAG.exempt, 0);
    // the path form for clients without custom headers
    r = await req(t.url + '/t/' + token(9000n) + '/anthropic/v1/messages', { body });
    assert.equal(r.status, 200);
    let m = await (await fetch(t.url + '/meter/' + tabB58)).json();
    assert.equal(m.paid_calls, '2');
    assert.equal(m.generation, '4000');
    assert.ok(verify(t.notary.pub, Buffer.from(m.settle_msg, 'hex'), Buffer.from(m.settle_sig, 'hex')), 'settle message signed by the notary');
    assert.equal(Buffer.from(m.settle_msg, 'hex').length, 186);
    // daily cap 100000 reached
    r = await req(t.url + '/v1/messages', { body, headers: { 'apostille-tab': token(9000n) } });
    assert.equal(r.status, 402);
    assert.equal(r.headers['apostille-error'], 'tab_daily_cap');
    // holder exemption: free, flagged, not in the meter chain
    fs.writeFileSync(t.tabsFile, JSON.stringify({ [tabB58]: { session_key_hash: sha256(sp).toString('hex'), deposit: '1000000', settled: '0', fee: '50000', daily_cap: '100000', opened_slot: '4000', holder: { until_slot: '5000', day: '0', used_today: 0 } } }));
    r = await req(t.url + '/v1/messages', { body, headers: { 'apostille-tab': token(9000n) } });
    assert.equal(r.status, 200);
    rc = checkView(await (await fetch(t.url + '/r/' + r.headers['apostille-id'])).json());
    assert.ok(rc.flags & FLAG.exempt);
    m = await (await fetch(t.url + '/meter/' + tabB58)).json();
    assert.equal(m.paid_calls, '2');
    assert.equal(m.exempt_calls, '1');
    assert.equal(m.calls, 3);
    assert.equal(m.tokens_in, String(21 * 3));
    // wrong session key
    const other = crypto.generateKeyPairSync('ed25519').privateKey;
    const op = rawPublicKey(other);
    const e = Buffer.alloc(8); e.writeBigUInt64LE(9000n);
    r = await req(t.url + '/v1/messages', { body, headers: { 'apostille-tab': b64u(Buffer.concat([tab, op, e, sign(other, tabMessage(g.notary.programId, g.notary.domain, tab, op, 9000n))])) } });
    assert.equal(r.status, 401);
  } finally { await t.stop(); await up2.close(); await rpc2.close(); }
});

test('restart (Grade B): an open batch is closed with the same key and promises stay valid', async () => {
  const up2 = await mockUpstream();
  const rpc2 = await mockRpc({ startSlot: 7000 });
  const t = await startGateway({ upstreamUrl: up2.url, rpcUrls: [rpc2.url] });
  const r = await req(t.url + '/v1/messages', { body: CASES[0][2] });
  const id = r.headers['apostille-id'];
  await t.stop();
  const t2 = await startGateway({ upstreamUrl: up2.url, rpcUrls: [rpc2.url], keyFile: t.keyFile, dir: t.dir });
  try {
    const v = await (await fetch(t2.url + '/r/' + id)).json();
    assert.equal(v.status, 'closed');
    checkView(v);
    const r2 = await req(t2.url + '/v1/messages', { body: CASES[0][2] });
    const v2 = await (await fetch(t2.url + '/r/' + r2.headers['apostille-id'])).json();
    assert.equal(BigInt(v2.seq), BigInt(v.seq) + 1n);
  } finally { await t2.stop(); await up2.close(); await rpc2.close(); }
});

test('max_leaves closes a batch by size', async () => {
  const up2 = await mockUpstream();
  const rpc2 = await mockRpc({ startSlot: 8000 });
  const t = await startGateway({ upstreamUrl: up2.url, rpcUrls: [rpc2.url], maxLeaves: 3 });
  try {
    const ids = [];
    for (let i = 0; i < 7; i++) ids.push((await req(t.url + '/v1/messages', { body: CASES[0][2] })).headers['apostille-id']);
    const views = await Promise.all(ids.map(async id => (await fetch(t.url + '/r/' + id)).json()));
    assert.deepEqual(views.map(v => [Number(v.seq) - Number(views[0].seq), v.index]), [[0, 0], [0, 1], [0, 2], [1, 0], [1, 1], [1, 2], [2, 0]]);
    for (const v of views.slice(0, 6)) { assert.equal(v.status, 'closed'); checkView(v); }
  } finally { await t.stop(); await up2.close(); await rpc2.close(); }
});

test('concurrency: 50 parallel streamed calls, all sealed with distinct indexes', async () => {
  const rs = await Promise.all(Array.from({ length: 50 }, () => req(g.url + '/openai/v1/chat/completions', { body: { ...CASES[3][2], stream: true } })));
  const views = await Promise.all(rs.map(async r => (await fetch(g.url + '/r/' + r.headers['apostille-id'])).json()));
  const keys = new Set(views.map(v => v.seq + ':' + v.index));
  assert.equal(keys.size, 50);
  for (const v of views) checkView(v);
});

test('AP-08: the upstream receives exactly the bytes the caller sent (the committed value is their strict parse)', async () => {
  const raw = '{ "model" : "claude-haiku-5-5",\n "max_tokens":64, "messages":[{"role":"user","content":"caf\\u00e9 \\/ \u00e9"}], "metadata":{"x":1.50} }';
  const r = await req(g.url + '/v1/messages', { body: raw });
  assert.equal(r.status, 200);
  const sent = up.seen[up.seen.length - 1];
  assert.equal(sent.body.toString('utf8'), raw);
  assert.equal(sent.headers['content-length'], String(Buffer.byteLength(raw)));
  for (const h of Object.keys(sent.headers)) assert.ok(!h.startsWith('apostille-'), 'no Apostille header goes upstream');
  const rc = checkView(await (await fetch(g.url + '/r/' + r.headers['apostille-id'])).json());
  const env = canon.requestEnvelope({ provider: 'anthropic', endpoint: 'anthropic.messages', model: 'claude-haiku-5-5', headers: {}, query: '', body: parseStrict(raw) });
  assert.equal(canon.requestCommit(Buffer.from(r.headers['apostille-salt'], 'hex'), env).toString('hex'), rc.request_commit.toString('hex'));
});

test('AP-17: the tab token in /t/<token>/ never reaches our access log or the upstream', async () => {
  const lines = g.lines.length;
  const tok = 'A'.repeat(184);
  const r = await req(g.url + '/t/' + tok + '/v1/messages', { body: CASES[0][2] });
  assert.ok(r.status >= 200);
  const sent = up.seen[up.seen.length - 1];
  assert.ok(!sent.url.includes(tok) && !JSON.stringify(sent.headers).includes(tok));
  assert.ok(!JSON.stringify(g.lines.slice(lines)).includes(tok));
});

test('A2-15: the query the upstream gets is the query committed (beta kept, repeated parameters refused)', async () => {
  const before = up.seen.length;
  const r = await req(g.url + '/v1/messages?beta=true&x=1&x=2', { body: CASES[0][2] });
  assert.equal(r.status, 400);
  assert.equal(r.headers['apostille-error'], 'query');
  assert.equal(up.seen.length, before);
  const ok = await req(g.url + '/v1/messages?beta=true', { body: CASES[0][2], headers: { 'anthropic-version': '2023-06-01' } });
  const rc = checkView(await (await fetch(g.url + '/r/' + ok.headers['apostille-id'])).json());
  const salt = Buffer.from(ok.headers['apostille-salt'], 'hex');
  const env = q => canon.requestEnvelope({ provider: 'anthropic', endpoint: 'anthropic.messages', model: 'claude-haiku-5-5', headers: { 'anthropic-version': '2023-06-01' }, query: q, body: CASES[0][2] });
  assert.equal(canon.requestCommit(salt, env('?beta=true')).toString('hex'), rc.request_commit.toString('hex'));
  assert.notEqual(canon.requestCommit(salt, env('')).toString('hex'), rc.request_commit.toString('hex'), 'beta is committed');
  assert.ok(up.seen[up.seen.length - 1].url.endsWith('?beta=true'));
});

test('A2-04/A2-16 over HTTP: 402 tab_reserve without a reservation, GET /reserve (token only), calls inside the reservation, /meter carries the top-up offer', async () => {
  const up2 = await mockUpstream();
  const rpc2 = await mockRpc({ startSlot: 5000 });
  const t = await startGateway({ upstreamUrl: up2.url, rpcUrls: [rpc2.url], open: false });
  try {
    const { privateKey } = crypto.generateKeyPairSync('ed25519');
    const sp = rawPublicKey(privateKey);
    const tab = crypto.randomBytes(32), tabB58 = b58encode(tab);
    const e = Buffer.alloc(8); e.writeBigUInt64LE(9000n);
    const token = b64u(Buffer.concat([tab, sp, e, sign(privateKey, tabMessage(t.notary.programId, t.notary.domain, tab, sp, 9000n))]));
    const put = meters => fs.writeFileSync(t.tabsFile, JSON.stringify({ [tabB58]: { session_key_hash: sha256(sp).toString('hex'), deposit: '50000000', settled: '0', fee: '50000', daily_cap: '50000000', opened_slot: '4000', meters } }));
    put([]);
    const body = CASES[0][2];
    const before = up2.seen.length;
    let r = await req(t.url + '/v1/messages', { body, headers: { 'apostille-tab': token } });
    assert.equal(r.status, 402);
    assert.equal(r.headers['apostille-error'], 'tab_reserve');
    assert.equal(up2.seen.length, before, 'nothing went upstream');
    assert.equal((await req(t.url + '/reserve', { method: 'GET' })).status, 401, 'no token, no reservation message');
    const o = JSON.parse((await req(t.url + '/reserve', { method: 'GET', headers: { 'apostille-tab': token } })).body);
    assert.equal(o.needed, true);
    assert.equal(o.reserved, String(200 * 50_000));
    assert.equal(Buffer.from(o.reserve_msg, 'hex').length, 131);
    assert.ok(verify(t.notary.pub, Buffer.from(o.reserve_msg, 'hex'), Buffer.from(o.reserve_sig, 'hex')));
    const viaPath = JSON.parse((await req(t.url + '/t/' + token + '/reserve', { method: 'GET' })).body);
    assert.equal(viaPath.reserve_msg, o.reserve_msg);
    // the reservation landed for 3 calls only: 3 calls pass, the 4th is refused
    put([{ notary: 1, paid: '0', exempt: '0', tokens_in: '0', tokens_out: '0', reserved: '150000', charged: '0' }]);
    for (let i = 0; i < 3; i++) assert.equal((await req(t.url + '/v1/messages', { body, headers: { 'apostille-tab': token } })).status, 200);
    r = await req(t.url + '/v1/messages', { body, headers: { 'apostille-tab': token } });
    assert.equal(r.headers['apostille-error'], 'tab_reserve');
    const m = await (await fetch(t.url + '/meter/' + tabB58)).json();
    assert.equal(m.paid_calls, '3');
    assert.equal(m.reserve.reserved, String(150_000 + 200 * 50_000 + 0), 'cumulative: what it holds plus one step');
    assert.equal((await (await fetch(t.url + '/meter/' + b58encode(crypto.randomBytes(32)))).json()).reserve, null, 'no offer for a tab this gateway never served');
  } finally { await t.stop(); await up2.close(); await rpc2.close(); }
});
