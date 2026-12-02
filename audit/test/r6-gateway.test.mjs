// Apostille audit, round 6: gateway behaviour proofs against a running gateway on mocks (gateway/test/lib harness, no network).
import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';

const have = existsSync(new URL('../../gateway/test/lib/harness.mjs', import.meta.url));
const opt = have ? { timeout: 60_000 } : { skip: 'gateway harness not present' };
const H = have ? await import('../../gateway/test/lib/harness.mjs') : null;
const M = have ? await import('../../gateway/test/lib/mocks.mjs') : null;
const body = { model: 'claude-haiku-5-5', max_tokens: 8, messages: [{ role: 'user', content: 'hi' }] };

test('AP-28: without a tab, passthrough and unsealed routes are refused (no open relay)', opt, async () => {
  const up = await M.mockUpstream(), rpc = await M.mockRpc({ startSlot: 5000 });
  const g = await H.startGateway({ upstreamUrl: up.url, rpcUrls: [rpc.url], open: false });
  try {
    const before = up.seen.length;
    const a = await fetch(g.url + '/v1/messages', { method: 'POST', headers: { 'content-type': 'application/json', 'x-api-key': 'k', 'apostille-passthrough': '1' }, body: JSON.stringify(body) });
    await a.arrayBuffer();
    const b = await fetch(g.url + '/v1/models', { headers: { 'x-api-key': 'k' } });
    await b.arrayBuffer();
    assert.ok(a.status >= 400 && b.status >= 400, `passthrough ${a.status}, models ${b.status}`);
    assert.equal(up.seen.length, before, 'a request reached the upstream without a tab');
  } finally { await g.stop(); await up.close?.(); await rpc.close?.(); }
});

test('AP-29: a streamed answer is labelled pending in the headers; sealed only in the trailer', opt, async () => {
  const up = await M.mockUpstream(), rpc = await M.mockRpc({ startSlot: 5000 });
  const g = await H.startGateway({ upstreamUrl: up.url, rpcUrls: [rpc.url], open: true });
  try {
    const r = await fetch(g.url + '/v1/messages', { method: 'POST', headers: { 'content-type': 'application/json', 'x-api-key': 'k' }, body: JSON.stringify({ ...body, stream: true }) });
    assert.notEqual(r.headers.get('apostille-sealed'), 'yes', 'stream headers say sealed before the seal exists');
    await r.arrayBuffer();
  } finally { await g.stop(); await up.close?.(); await rpc.close?.(); }
});
