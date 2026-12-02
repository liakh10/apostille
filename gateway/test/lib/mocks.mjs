// Local mocks: a provider upstream (all five providers' shapes) and a Solana JSON-RPC that answers getLatestBlockhash.
import http from 'node:http';
import zlib from 'node:zlib';
import crypto from 'node:crypto';
import * as F from './fixtures.mjs';
import { b58encode } from '../../src/b58.mjs';

/** Mock upstream. Every request is recorded (method, url, headers, body) in `seen`. Scenario via the request header x-mock. */
export async function mockUpstream() {
  const seen = [];
  const server = http.createServer((req, res) => {
    const chunks = [];
    req.on('data', c => chunks.push(c));
    req.on('end', async () => {
      const body = Buffer.concat(chunks);
      seen.push({ method: req.method, url: req.url, headers: req.headers, body });
      const mode = req.headers['x-mock'] || '';
      let j = {};
      try { j = JSON.parse(body.toString() || '{}'); } catch { /* raw */ }
      const path = req.url.split('?')[0];
      const rid = { 'request-id': 'req_mock_1', 'x-request-id': 'xreq_mock_1' };
      if (req.method === 'GET') { res.writeHead(200, { 'content-type': 'application/json', ...rid }); return res.end(JSON.stringify({ data: [{ id: 'm1' }] })); }
      if (mode === 'status429') { res.writeHead(429, { 'content-type': 'application/json', ...rid }); return res.end(JSON.stringify({ type: 'error', error: { type: 'rate_limit_error', message: 'slow down' } })); }
      if (mode === 'html502') { res.writeHead(502, { 'content-type': 'text/html' }); return res.end('<html>bad gateway</html>'); }
      let stream = j.stream === true || path.endsWith(':streamGenerateContent');
      let text, json;
      if (path.endsWith('/v1/messages')) { if (stream) text = mode === 'thinking' ? F.anthropic.thinkingStream() : mode === 'error' ? F.anthropic.errorStream() : F.anthropic.stream(); else json = F.anthropic.message; }
      else if (path.endsWith('/chat/completions')) {
        const extra = path.includes('/api/') ? { provider: 'MockProvider', model: 'mock/model-a' } : {};
        if (stream) text = F.chat.stream(extra); else json = { ...F.chat.completion, ...extra };
      } else if (path.endsWith('/responses')) { if (stream) text = F.responses.stream(); else json = F.responses.response; }
      else if (path.includes(':streamGenerateContent')) {
        if (/alt=sse/.test(req.url)) text = F.google.stream();
        else { json = F.google.chunks(); stream = false; }
      } else if (path.includes(':generateContent')) json = F.google.response;
      else { res.writeHead(404); return res.end('{}'); }
      if (text !== undefined) {
        res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-cache', ...rid });
        if (mode === 'cut') { res.write(text.slice(0, Math.floor(text.length / 2))); return setTimeout(() => res.destroy(), 30); }
        // dribble the stream in odd-sized pieces so the gateway sees arbitrary chunk boundaries
        const b = Buffer.from(text);
        const step = mode === 'slow' ? 7 : 61;
        for (let o = 0; o < b.length; o += step) {
          res.write(b.subarray(o, o + step));
          if (mode === 'slow') await new Promise(r => setTimeout(r, 2));
        }
        return res.end();
      }
      let out = Buffer.from(JSON.stringify(json));
      const h = { 'content-type': 'application/json', ...rid };
      if (mode === 'gzip') { out = zlib.gzipSync(out); h['content-encoding'] = 'gzip'; }
      h['content-length'] = out.length;
      res.writeHead(200, h);
      res.end(out);
    });
  });
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  const url = `http://127.0.0.1:${server.address().port}`;
  return { server, url, seen, close: () => new Promise(r => { server.closeAllConnections(); server.close(r); }) };
}

/** The test cluster's genesis hash (the notary's domain in every test). */
export const TEST_GENESIS = b58encode(crypto.createHash('sha256').update('apostille test cluster').digest());

/** Mock JSON-RPC: getLatestBlockhash at a slot that advances by `step` per call (or a fixed slot via setSlot). */
export async function mockRpc({ startSlot = 1000, step = 0 } = {}) {
  let slot = startSlot;
  const state = { calls: 0, down: false };
  const server = http.createServer((req, res) => {
    const chunks = [];
    req.on('data', c => chunks.push(c));
    req.on('end', () => {
      state.calls++;
      if (state.down) { res.writeHead(503); return res.end(); }
      const j = JSON.parse(Buffer.concat(chunks).toString());
      if (j.method === 'getGenesisHash') { res.writeHead(200, { 'content-type': 'application/json' }); return res.end(JSON.stringify({ jsonrpc: '2.0', id: j.id, result: TEST_GENESIS })); }
      const hash = b58encode(crypto.createHash('sha256').update('slot' + slot).digest());
      const result = { context: { slot }, value: { blockhash: hash, lastValidBlockHeight: slot + 150 } };
      slot += step;
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ jsonrpc: '2.0', id: j.id, result }));
    });
  });
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  return { url: `http://127.0.0.1:${server.address().port}`, state, setSlot: s => { slot = s; }, getSlot: () => slot, close: () => new Promise(r => { server.closeAllConnections(); server.close(r); }) };
}
