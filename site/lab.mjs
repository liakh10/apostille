// The lab harness endpoints (served only by site/serve.mjs on 127.0.0.1; never deployed). Plain glue over the local stack:
//   GET  /lab/health          gateway (5891 /healthz, /notary), API (/v1/stats through this server), local validator (getSlot)
//   POST /lab/call            one call through the local gateway: { prompt, model, publish } → status, Apostille-* headers, body
//   GET  /lab/receipt/:id     the receipt from the API, or from the gateway's GET /r/:id while it is still in flight
//   POST /lab/cpi             { id } → runs the program part's hook `program/test/lab-cpi.mjs <id>` (the example consumer's check)
//   POST /lab/fault           runs the verifier part's hook `log/bin/drill.mjs` (a wrong batch → prove_omission pays the prover)
// Hooks print one JSON object on stdout; a missing hook answers 501 with the path it expects.
// The provider key comes only from the environment of this process (ANTHROPIC_API_KEY / OPENAI_API_KEY), is sent only to the
// local gateway, and is never logged, echoed or returned. Spending is guarded by the gateway's lab budget (APOSTILLE_BUDGET_USD).
import fs from 'node:fs';
import path from 'node:path';
import { execFile } from 'node:child_process';

const GATEWAY = (process.env.APOSTILLE_GATEWAY || 'http://127.0.0.1:5891').replace(/\/$/, '');
const RPC = process.env.APOSTILLE_RPC || 'http://127.0.0.1:42899';
const MODELS = { 'claude-haiku-5-5': 'anthropic' };   // the cheapest exact model only (BUILD: budget guard)
const MAX_TOKENS = 160;

const send = (res, code, o) => { res.writeHead(code, { 'content-type': 'application/json', 'cache-control': 'no-store' }); res.end(JSON.stringify(o)); };

async function body(req) {
  const chunks = [];
  let n = 0;
  for await (const c of req) { n += c.length; if (n > 16 * 1024) throw new Error('too large'); chunks.push(c); }
  return chunks.length ? JSON.parse(Buffer.concat(chunks).toString('utf8')) : {};
}

async function probe(url, init) {
  try {
    const r = await fetch(url, { ...init, signal: AbortSignal.timeout(2500) });
    const text = await r.text();
    let j = null;
    try { j = JSON.parse(text); } catch { /* not json */ }
    return { ok: r.ok, status: r.status, json: j };
  } catch (e) {
    return { ok: false, status: 0, error: e.cause?.code || e.name };
  }
}

function hook(root, rel, args) {
  const file = path.join(root, rel);
  if (!fs.existsSync(file)) return Promise.resolve({ code: 501, out: { error: `not wired yet: expected ${rel} (prints one JSON object)` } });
  return new Promise(resolve => {
    execFile(process.execPath, [file, ...args], { cwd: root, timeout: 120_000, maxBuffer: 4 << 20, env: { ...process.env, ANTHROPIC_API_KEY: '', OPENAI_API_KEY: '' } }, (err, stdout, stderr) => {
      const last = String(stdout).trim().split('\n').pop() || '';
      let out;
      try { out = JSON.parse(last); } catch { out = { error: err ? String(stderr).trim().split('\n').slice(-3).join(' ') || err.message : 'the hook printed no JSON' }; }
      resolve({ code: err ? 500 : 200, out });
    });
  });
}

export async function handle(req, res, url, { root }) {
  const p = url.pathname;
  try {
    if (p === '/lab/health' && req.method === 'GET') {
      const port = url.port || 5893;
      const [gw, notary, api, chain] = await Promise.all([
        probe(`${GATEWAY}/healthz`),
        probe(`${GATEWAY}/notary`),
        probe(`http://127.0.0.1:${port}/v1/stats`),
        probe(RPC, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'getSlot', params: [{ commitment: 'confirmed' }] }) }),
      ]);
      return send(res, 200, {
        gateway: { ok: gw.ok, url: GATEWAY, detail: gw.json || gw.error || gw.status },
        notary: notary.json || null,
        api: { ok: api.ok, detail: api.ok ? { calls_logged: api.json?.calls_logged, batches: api.json?.batches, slot: api.json?.slot } : api.json?.error || api.error || api.status },
        chain: { ok: chain.ok && !!chain.json?.result, rpc: RPC, slot: chain.json?.result ?? null },
        key: { anthropic: !!process.env.ANTHROPIC_API_KEY },
        hooks: { cpi: fs.existsSync(path.join(root, 'program/test/lab-cpi.mjs')), fault: fs.existsSync(path.join(root, 'log/bin/drill.mjs')) },
      });
    }
    if (p === '/lab/call' && req.method === 'POST') {
      const b = await body(req);
      const model = String(b.model || 'claude-haiku-5-5');
      if (!MODELS[model]) return send(res, 400, { error: `the lab calls only ${Object.keys(MODELS).join(', ')}` });
      const prompt = String(b.prompt || '').slice(0, 2000);
      if (!prompt.trim()) return send(res, 400, { error: 'empty prompt' });
      const key = process.env.ANTHROPIC_API_KEY;
      if (!key) return send(res, 412, { error: 'start serve.mjs with ANTHROPIC_API_KEY in its environment (never pasted into the page)' });
      const headers = { 'content-type': 'application/json', 'anthropic-version': '2023-06-01', 'x-api-key': key };
      if (b.publish) headers['apostille-publish'] = '1';
      if (b.tab) headers['apostille-tab'] = String(b.tab);
      const t0 = Date.now();
      let r;
      try {
        r = await fetch(`${GATEWAY}/anthropic/v1/messages`, { method: 'POST', headers, body: JSON.stringify({ model, max_tokens: MAX_TOKENS, messages: [{ role: 'user', content: prompt }] }), signal: AbortSignal.timeout(90_000) });
      } catch (e) {
        return send(res, 502, { error: `the gateway at ${GATEWAY} is not answering (${e.cause?.code || e.name})` });
      }
      const text = await r.text();
      const ap = {};
      for (const [k, v] of r.headers) if (k.startsWith('apostille-')) ap[k] = v;
      let j = null;
      try { j = JSON.parse(text); } catch { /* keep text */ }
      return send(res, 200, { status: r.status, ms: Date.now() - t0, apostille: ap, body: j ?? text });
    }
    const m = /^\/lab\/receipt\/([A-Za-z0-9._:-]{1,128})$/.exec(p);
    if (m && req.method === 'GET') {
      const port = url.port || 5893;
      const api = await probe(`http://127.0.0.1:${port}/v1/receipts/${encodeURIComponent(m[1])}`);
      if (api.ok) return send(res, 200, { source: 'api', view: api.json });
      const gw = await probe(`${GATEWAY}/r/${encodeURIComponent(m[1])}`);
      if (gw.ok) return send(res, 200, { source: 'gateway', view: gw.json });
      return send(res, 404, { error: 'not in the API or the gateway yet' });
    }
    if (p === '/lab/cpi' && req.method === 'POST') {
      const b = await body(req);
      if (!/^[A-Za-z0-9._:-]{1,128}$/.test(String(b.id || ''))) return send(res, 400, { error: 'bad id' });
      const { code, out } = await hook(root, 'program/test/lab-cpi.mjs', [String(b.id)]);
      return send(res, code, out);
    }
    if (p === '/lab/fault' && req.method === 'POST') {
      const { code, out } = await hook(root, 'log/bin/drill.mjs', ['--json']);
      return send(res, code, out);
    }
    return send(res, 404, { error: 'no such lab route' });
  } catch (e) {
    return send(res, 500, { error: String(e.message || e).replace(/sk-[A-Za-z0-9_-]+/g, '[key]') });
  }
}
