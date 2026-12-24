// The provider key is never kept: a gateway child process handles buffered, streamed, passthrough, error and tab calls with a
// recognisable fake key (mock upstream), then writes a V8 heap snapshot; the key must be absent from the snapshot, the process output
// and every file it wrote. A control string the gateway does hold (its notary id) must be found, so a zero means something.
// (The live run, test/live/live.mjs, repeats this with the real key against the real provider.)
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { spawn } from 'node:child_process';
import { testPqPem } from './lib/pq.mjs';
import { fileURLToPath } from 'node:url';
import { mockUpstream, mockRpc } from './lib/mocks.mjs';
import { tempDir, writeKey } from './lib/harness.mjs';

const BIN = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../bin/gateway.mjs');

test('the provider key is absent from heap, logs and data after every kind of call', { timeout: 120_000 }, async () => {
  const up = await mockUpstream();
  const rpc = await mockRpc({ startSlot: 3000 });
  const dir = tempDir('keyleak');
  const key = writeKey(dir);
  const port = 20000 + Math.floor(Math.random() * 20000);
  const overrides = Object.fromEntries(['anthropic', 'openai', 'google', 'xai', 'openrouter'].map(p => [p, up.url]));
  const logFile = path.join(dir, 'out.log');
  const out = fs.openSync(logFile, 'w');
  const child = spawn(process.execPath, ['--heapsnapshot-signal=SIGUSR2', BIN], {
    cwd: dir, stdio: ['ignore', out, out],
    env: { PATH: process.env.PATH, HOME: process.env.HOME, APOSTILLE_PQ_KEY: await testPqPem(), APOSTILLE_LAB: '1', APOSTILLE_OPEN: '1', APOSTILLE_PORT: String(port), APOSTILLE_DATA: path.join(dir, 'data'), APOSTILLE_RPCS: rpc.url, APOSTILLE_NOTARY_KEY: key.file, APOSTILLE_UPSTREAM_OVERRIDES: JSON.stringify(overrides), APOSTILLE_BATCH_SLOTS: '5', APOSTILLE_CLOCK_INTERVAL_MS: '100' },
  });
  try {
    const gw = `http://127.0.0.1:${port}`;
    let health;
    for (let i = 0; i < 100 && !health; i++) { try { health = await (await fetch(gw + '/healthz')).json(); } catch { await new Promise(r => setTimeout(r, 100)); } }
    assert.ok(health?.notary);
    const KEY = 'sk-ant-api99-' + crypto.randomBytes(30).toString('base64url');
    const GKEY = 'AIzaFake' + crypto.randomBytes(20).toString('base64url');
    const B = { model: 'claude-haiku-5-5', max_tokens: 8, messages: [{ role: 'user', content: 'hi' }] };
    const calls = [
      ['/v1/messages', { 'x-api-key': KEY }, B], ['/v1/messages', { 'x-api-key': KEY }, { ...B, stream: true }],
      ['/anthropic/v1/chat/completions', { authorization: 'Bearer ' + KEY }, { ...B, stream: true }],
      ['/openai/v1/responses', { authorization: 'Bearer ' + KEY }, { model: 'm', input: 'x', stream: true }],
      ['/google/v1beta/models/g:streamGenerateContent?alt=sse', { 'x-goog-api-key': GKEY }, { contents: [] }],
      ['/google/v1beta/models/g:generateContent?key=' + GKEY, {}, { contents: [] }],
      ['/v1/messages', { 'x-api-key': KEY, 'x-mock': 'status429' }, B], ['/v1/messages', { 'x-api-key': KEY, 'x-mock': 'cut' }, { ...B, stream: true }],
      ['/v1/messages', { 'x-api-key': KEY, 'apostille-passthrough': '1' }, B], ['/v1/messages', { 'x-api-key': KEY }, '{"a":1,"a":2}'],
      ['/v1/messages', { 'x-api-key': KEY, 'apostille-publish': '1' }, B], ['/v1/messages', { 'x-api-key': KEY, 'apostille-tab': 'bad' }, B],
    ];
    for (const [p, h, b] of calls) {
      try {
        const r = await fetch(gw + p, { method: p.includes('models') && !p.includes(':') ? 'GET' : 'POST', headers: { 'content-type': 'application/json', ...h }, body: typeof b === 'string' ? b : JSON.stringify(b) });
        await r.arrayBuffer();
      } catch { /* the cut stream */ }
    }
    const models = await fetch(gw + '/v1/models', { headers: { 'x-api-key': KEY } }); await models.arrayBuffer();
    assert.ok(up.seen.some(s => s.headers['x-api-key'] === KEY), 'the key did reach the upstream');
    rpc.setSlot(3100); // close the batch
    await new Promise(r => setTimeout(r, 400));
    child.kill('SIGUSR2');
    let snap;
    for (let i = 0; i < 200 && !snap; i++) { await new Promise(r => setTimeout(r, 100)); snap = fs.readdirSync(dir).find(f => f.endsWith('.heapsnapshot')); }
    assert.ok(snap, 'heap snapshot written');
    // the snapshot is complete when it parses as JSON (it is written in pieces; a busy machine pauses between them)
    let heap;
    for (let i = 0; i < 300; i++) {
      await new Promise(r => setTimeout(r, 200));
      heap = fs.readFileSync(path.join(dir, snap));
      try { JSON.parse(heap); break; } catch { heap = null; }
    }
    assert.ok(heap, 'complete heap snapshot');
    fs.rmSync(path.join(dir, snap));
    const needles = [KEY, KEY.slice(0, 20), KEY.slice(-20), GKEY].map(s => Buffer.from(s));
    const has = buf => needles.some(n => buf.includes(n));
    assert.ok(heap.includes(Buffer.from(health.notary)), 'control: the snapshot search finds the notary id');
    assert.equal(has(heap), false, 'key in the heap snapshot');
    assert.equal(has(fs.readFileSync(logFile)), false, 'key in the process output');
    const walk = d => fs.readdirSync(d, { withFileTypes: true }).flatMap(e => (e.isDirectory() ? walk(path.join(d, e.name)) : [path.join(d, e.name)]));
    const files = walk(path.join(dir, 'data'));
    assert.ok(files.some(f => f.endsWith('head.json')));
    for (const f of files) assert.equal(has(fs.readFileSync(f)), false, 'key in ' + f);
  } finally { child.kill('SIGTERM'); await up.close(); await rpc.close(); }
});
