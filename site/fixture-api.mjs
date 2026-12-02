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

export function fixtureApi(url, res) {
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
    return r ? send(200, r) : send(404, { error: 'unknown receipt' });
  }
  if (p === '/census') return send(200, f.census);
  if (p === '/batches') return send(200, { items: f.batches.slice(0, limit) });
  if (p === '/witnesses') return send(200, { items: f.witnesses });
  if (p === '/notaries') return send(200, { items: f.notaries });
  if (p === '/status') return send(200, f.status);
  return send(404, { error: 'not in the fixture' });
}
