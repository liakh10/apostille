// The only data seam of the site: every page reads /v1/* through these functions (CONTRACT §9, owned by devx).
// There is no client-side fixture: a page shows what /v1 returns or an honest empty or unavailable state. (Local development
// can point /v1 at a fixture: node site/serve.mjs --fixtures.) Errors return null.

const cfg = (typeof window !== 'undefined' && window.APOSTILLE) || {};
const API = (cfg.API || '').replace(/\/$/, '');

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

/* ------------------------------------------------------------ API */
export async function stats() {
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
  const p = new URLSearchParams();
  if (q.limit) p.set('limit', q.limit);
  if (q.before) p.set('before', q.before);
  if (q.provider) p.set('provider', q.provider);
  return get(`/receipts${p.size ? `?${p}` : ''}`);
}

export async function receipt(id) {
  return graded(await get(`/receipts/${encodeURIComponent(id)}`));
}

export async function latest() {
  const r = await receipts({ limit: 1 });
  return r?.items?.[0] || null;
}

export async function census(window = 'day') {
  return get(`/census?window=${encodeURIComponent(window)}`);
}

export async function batches(limit = 20) {
  return get(`/batches?limit=${limit}`);
}

export async function witnesses() {
  return get('/witnesses');
}

export async function notaries() {
  return get('/notaries');
}

export async function status() {
  return get('/status');
}

export const href = u => u;
