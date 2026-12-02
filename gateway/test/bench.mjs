#!/usr/bin/env node
// Latency budget (SPEC §6: added latency <= 40 ms p50 to first byte). Same mock upstream, same requests, direct vs through the gateway;
// streamed requests measure time to first byte, buffered ones the whole answer (the gateway must seal before it answers those).
// Usage: node test/bench.mjs [N]
import { mockUpstream, mockRpc } from './lib/mocks.mjs';
import { startGateway } from './lib/harness.mjs';

const N = Number(process.argv[2] || 300);
const up = await mockUpstream();
const rpc = await mockRpc();
const g = await startGateway({ upstreamUrl: up.url, rpcUrls: [rpc.url] });
const body = s => JSON.stringify({ model: 'claude-haiku-5-5', max_tokens: 64, messages: [{ role: 'user', content: 'x'.repeat(2000) }], stream: s });
async function once(url, stream) {
  const t0 = performance.now();
  const r = await fetch(url, { method: 'POST', headers: { 'content-type': 'application/json', 'x-api-key': 'k' }, body: body(stream) });
  const rd = r.body.getReader();
  await rd.read();
  const ttfb = performance.now() - t0;
  while (!(await rd.read()).done);
  return { ttfb, total: performance.now() - t0 };
}
const q = (a, p) => [...a].sort((x, y) => x - y)[Math.floor(a.length * p)];
const res = {};
for (const stream of [true, false]) {
  for (let i = 0; i < 20; i++) { await once(up.url + '/v1/messages', stream); await once(g.url + '/v1/messages', stream); } // warm up
  const d = [], v = [];
  for (let i = 0; i < N; i++) { d.push(await once(up.url + '/v1/messages', stream)); v.push(await once(g.url + '/v1/messages', stream)); }
  const k = stream ? 'ttfb' : 'total';
  res[stream ? 'streamed_ttfb' : 'buffered_total'] = { n: N, direct_p50: +q(d.map(x => x[k]), 0.5).toFixed(2), via_p50: +q(v.map(x => x[k]), 0.5).toFixed(2), added_p50: +(q(v.map(x => x[k]), 0.5) - q(d.map(x => x[k]), 0.5)).toFixed(2), added_p95: +(q(v.map(x => x[k]), 0.95) - q(d.map(x => x[k]), 0.95)).toFixed(2) };
}
// concurrency: 200 parallel streams (SPEC §12 launch target per notary)
const t0 = performance.now();
// connections open 1 ms apart: macOS caps the listen backlog at 128 (kern.ipc.somaxconn), Linux CVMs take 4096
const all = await Promise.all(Array.from({ length: 200 }, (_, i) => new Promise(r => setTimeout(r, 3 * i)).then(() => once(g.url + '/v1/messages', true))));
res.concurrent_200_streams = { wall_ms: +(performance.now() - t0).toFixed(1), ttfb_p50: +q(all.map(x => x.ttfb), 0.5).toFixed(2), ttfb_p95: +q(all.map(x => x.ttfb), 0.95).toFixed(2), sealed: g.gw.stats.sealed };
console.log(JSON.stringify(res, null, 1));
await g.stop(); await up.close(); await rpc.close();
