// The only data seam of the site: every page reads /v1/* through these functions (CONTRACT §9, owned by devx).
// Development fixture (ui/fixture.json) only when the URL has ?fixture; a deployed page never falls back to it.
// Errors return null so each page can show an honest unavailable state.

const cfg = (typeof window !== 'undefined' && window.APOSTILLE) || {};
const API = (cfg.API || '').replace(/\/$/, '');
export const FIXTURE = typeof location !== 'undefined' && new URLSearchParams(location.search).has('fixture');

async function get(path, { timeout = 8000 } = {}) {
  const ctl = new AbortController();
  const t = setTimeout(() => ctl.abort(), timeout);
  try {
    const r = await fetch(`${API}/v1${path}`, { signal: ctl.signal, headers: { accept: 'application/json' } });
    if (r.status === 404) return { __missing: true };
    if (!r.ok) return null;
    return await r.json();
  } catch {
    return null;
  } finally {
    clearTimeout(t);
  }
}

/* ------------------------------------------------------------ fixture (development only) */
let fx = null;
const T0 = Date.now();
async function fixture() {
  if (!fx) fx = fetch('/ui/fixture.json').then(r => r.json());
  return fx;
}
// the fixture "arrives" one receipt every 6 s, starting 24 receipts behind its newest
const revealed = () => Math.max(0, 24 - Math.floor((Date.now() - T0) / 6000));

async function fxReceipts({ limit = 50, before, provider } = {}) {
  const f = await fixture();
  let list = f.receipts.slice(revealed());
  if (provider) list = list.filter(r => r.provider === provider);
  if (before) { const i = list.findIndex(r => r.id === before); list = i >= 0 ? list.slice(i + 1) : list; }
  const items = list.slice(0, limit);
  return { items, next: list.length > limit ? items.at(-1).id : null };
}

/* ------------------------------------------------------------ API */
export async function stats() {
  if (FIXTURE) {
    const f = await fixture();
    const extra = 24 - revealed();
    return { ...f.stats, calls_paid: f.stats.calls_paid + extra, tokens_in: f.stats.tokens_in + extra * 2100, tokens_out: f.stats.tokens_out + extra * 480 };
  }
  return get('/stats');
}

/* registered grades (audit AP-04): a receipt's flag bits are what the notary claims; the page shows the grade the
   Notary account holds, read from /v1/notaries (cached a minute). No registration known → the stamp says B. */
let gradeCache = null, gradeAt = 0;
async function grades() {
  if (!gradeCache || Date.now() - gradeAt > 60000) {
    gradeAt = Date.now();
    gradeCache = notaries().then(n => Object.fromEntries((n?.items || []).map(x => [x.pubkey, x.grade])));
  }
  return gradeCache;
}
async function graded(v) {
  if (!v || v.__missing) return v;
  const g = await grades();
  const key = v.receipt?.notary || v.batch?.notary;
  return { ...v, registered_grade: g[key] || null };
}

export async function receipts(q = {}) {
  const r = await rawReceipts(q);
  if (r?.items) r.items = await Promise.all(r.items.map(graded));
  return r;
}

async function rawReceipts(q) {
  if (FIXTURE) return fxReceipts(q);
  const p = new URLSearchParams();
  if (q.limit) p.set('limit', q.limit);
  if (q.before) p.set('before', q.before);
  if (q.provider) p.set('provider', q.provider);
  return get(`/receipts${p.size ? `?${p}` : ''}`);
}

export async function receipt(id) {
  if (FIXTURE) return graded((await fixture()).receipts.find(r => r.id === id) || { __missing: true });
  return graded(await get(`/receipts/${encodeURIComponent(id)}`));
}

export async function latest() {
  const r = await receipts({ limit: 1 });
  return r?.items?.[0] || null;
}

export async function census(window = 'day') {
  if (FIXTURE) return (await fixture()).census;
  return get(`/census?window=${encodeURIComponent(window)}`);
}

export async function batches(limit = 20) {
  if (FIXTURE) return { items: (await fixture()).batches.slice(0, limit) };
  return get(`/batches?limit=${limit}`);
}

export async function witnesses() {
  if (FIXTURE) return { items: (await fixture()).witnesses };
  return get('/witnesses');
}

export async function notaries() {
  if (FIXTURE) return { items: (await fixture()).notaries };
  return get('/notaries');
}

export async function status() {
  if (FIXTURE) return (await fixture()).status;
  return get('/status');
}

/** keep a link inside fixture mode while developing */
export const href = u => (FIXTURE ? `${u}${u.includes('?') ? '&' : '?'}fixture` : u);
