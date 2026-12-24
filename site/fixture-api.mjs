// /v1/* answered from site/fixtures/fixture.json for local development (serve.mjs --fixtures). Never deployed. The shapes follow the
// site's proposal on BOARD (devx owns the final CONTRACT §9); when the real API runs on 5892, serve.mjs proxies to it.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const FILE = path.join(here, 'fixtures/fixture.json');
let fx = null, mtime = 0;
const load = () => {
  const m = fs.statSync(FILE).mtimeMs;
  if (!fx || m !== mtime) { fx = JSON.parse(fs.readFileSync(FILE, 'utf8')); mtime = m; }
  return fx;
};
const T0 = Date.now();
const revealed = () => Math.max(0, 24 - Math.floor((Date.now() - T0) / 6000));

// receipts are signed with SLH-DSA on demand, by a key made for this process (a signature is 7,856 bytes: the file holds none)
let pqKey = null;
export const fixturePq = () => (pqKey ??= import('../gateway/src/pq.mjs').then(async m => m.pqSigner(await m.pqGenerate())));
export async function signFixture(v) {
  const sdk = await import('../sdk/dist/index.js');
  const r = v.receipt;
  const msg = sdk.promiseMessage(v.program_id, v.domain, r.notary, r.batch_seq, r.leaf_index, v.leaf, v.issue_slot);
  return { ...v, pq_alg: sdk.PQ_ALG, pq_sig: Buffer.from(await (await fixturePq()).sign(Buffer.from(msg))).toString('base64') };
}

export async function fixtureApi(url, res, req) {
  const f = load();
  const send = (code, o) => { res.writeHead(code, { 'content-type': 'application/json', 'cache-control': 'no-store' }); res.end(JSON.stringify(o)); };
  const q = url.searchParams;
  const p = url.pathname.replace(/^\/v1/, '').replace(/\/$/, '');
  const limit = Math.min(200, Number(q.get('limit')) || 50);
  if (p === '/stats') {
    const extra = 24 - revealed();
    return send(200, { ...f.stats, calls_paid: f.stats.calls_paid + extra });
  }
  if (p === '/receipts') {
    let list = f.receipts.slice(revealed());
    if (q.get('provider')) list = list.filter(r => r.provider === q.get('provider'));
    if (q.get('before')) { const i = list.findIndex(r => r.id === q.get('before')); if (i >= 0) list = list.slice(i + 1); }
    const items = list.slice(0, limit);
    return send(200, { items, next: list.length > limit ? items.at(-1).id : null });
  }
  let m;
  if ((m = /^\/receipts\/(.+)$/.exec(p))) {
    const r = f.receipts.find(x => x.id === decodeURIComponent(m[1]));
    return r ? send(200, await signFixture(r)) : send(404, { error: 'unknown receipt' });
  }
  if (p === '/pq/verify' && req?.method === 'POST') {
    let t = '';
    for await (const c of req) t += c;
    const { handleV1 } = await import('../api/v1/_core.js');
    const o = await handleV1({ method: 'POST', path: '/v1/pq/verify', headers: {}, body: JSON.parse(t), source: {} });
    res.writeHead(o.status, { 'content-type': 'application/json' });
    return res.end(o.body);
  }
  if (p === '/census') return send(200, f.census);
  if (p === '/batches') return send(200, { items: f.batches.slice(0, limit) });
  if (p === '/witnesses') return send(200, { items: f.witnesses });
  if (p === '/notaries') return send(200, { items: f.notaries });
  if (p === '/status') return send(200, f.status);
  return send(404, { error: 'not in the fixture' });
}
