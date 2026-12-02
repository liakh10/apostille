// Audit A2-10 and A2-06: who pays is decided from the headers before the body is read; bodies have a declared and a counted cap and a
// read timeout; concurrent sends of one x402 payment buy one call.
import test from 'node:test';
import assert from 'node:assert/strict';
import net from 'node:net';
import http from 'node:http';
import crypto from 'node:crypto';
import { mockUpstream, mockRpc } from './lib/mocks.mjs';
import { startGateway } from './lib/harness.mjs';

function raw(port, head, bodyPart) {
  return new Promise(resolve => {
    const s = net.connect(port, '127.0.0.1');
    let out = '';
    const t0 = Date.now();
    s.on('data', d => { out += d; });
    s.on('close', () => resolve({ out, ms: Date.now() - t0 }));
    s.on('error', () => resolve({ out, ms: Date.now() - t0 }));
    s.write(head);
    if (bodyPart) s.write(bodyPart);
    setTimeout(() => s.destroy(), 5000);
  });
}

test('A2-10: an unauthenticated request is refused from its headers, before its body is read', async () => {
  const up = await mockUpstream();
  const rpc = await mockRpc();
  const g = await startGateway({ upstreamUrl: up.url, rpcUrls: [rpc.url], open: false });
  try {
    const port = Number(new URL(g.url).port);
    const r = await raw(port, `POST /v1/messages HTTP/1.1\r\nhost: x\r\ncontent-type: application/json\r\ncontent-length: ${30 * 1024 * 1024}\r\n\r\n`, Buffer.alloc(1024, 0x20));
    assert.match(r.out, /^HTTP\/1\.1 401/);
    assert.ok(r.ms < 2000, `answered in ${r.ms} ms without the body`);
    const big = await raw(port, `POST /v1/messages HTTP/1.1\r\nhost: x\r\napostille-tab: x\r\ncontent-length: ${64 * 1024 * 1024}\r\n\r\n`);
    assert.match(big.out, /^HTTP\/1\.1 413/, 'a declared body over the cap is refused at once');
    assert.ok(g.gw.server.requestTimeout > 0);
  } finally { await g.stop(); await up.close(); await rpc.close(); }
});

test('A2-10: a body that never completes gets 408 after the body timeout; the per-address cap answers 429', async () => {
  const up = await mockUpstream();
  const rpc = await mockRpc();
  const g = await startGateway({ upstreamUrl: up.url, rpcUrls: [rpc.url], open: true, gwOpts: { bodyTimeoutMs: 300, maxPerIp: 2 } });
  try {
    const port = Number(new URL(g.url).port);
    const r = await raw(port, `POST /v1/messages HTTP/1.1\r\nhost: x\r\ncontent-type: application/json\r\ncontent-length: 1000\r\n\r\n`, '{"model"');
    assert.match(r.out, /^HTTP\/1\.1 408/);
    const held = [0, 1].map(() => raw(port, `POST /v1/messages HTTP/1.1\r\nhost: x\r\ncontent-length: 1000\r\n\r\n`, '{'));
    await new Promise(x => setTimeout(x, 100));
    const third = await raw(port, `POST /v1/messages HTTP/1.1\r\nhost: x\r\ncontent-length: 2\r\n\r\n`, '{}');
    assert.match(third.out, /^HTTP\/1\.1 429/);
    await Promise.all(held);
  } finally { await g.stop(); await up.close(); await rpc.close(); }
});
