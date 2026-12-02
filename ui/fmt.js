// Formatting helpers shared by the browser pages, the build and the OG card (no DOM, no dependencies).

export const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

/** the host printed on stamps and cards: never a *.vercel.app deployment address (house rule), so with no DOMAIN set it is '' */
export function publicHost(h) {
  const x = String(h || '').replace(/^https?:\/\//, '').replace(/\/.*$/, '');
  return /(^|\.)vercel\.app$/i.test(x.split(':')[0]) ? '' : x;
}

/** digits grouped by thin spaces, the way the stamp types numbers: 476 470 669 */
export function group(n, sep = ' ') {
  if (n === null || n === undefined || n === '') return '';
  const s = String(n);
  if (!/^\d+$/.test(s)) return s;
  return s.replace(/\B(?=(\d{3})+(?!\d))/g, sep);
}

/** counters: 1,204,577 */
export function comma(n) {
  if (n === null || n === undefined || n === '') return '';
  const s = String(typeof n === 'bigint' ? n : Math.trunc(Number(n)));
  return s.replace(/\B(?=(\d{3})+(?!\d))/g, ',');
}

/** 1.2M, 48.3k for compact tiles */
export function compact(n) {
  const x = Number(n);
  if (!Number.isFinite(x)) return '';
  if (x >= 1e9) return (x / 1e9).toFixed(x >= 1e10 ? 0 : 1).replace(/\.0$/, '') + 'B';
  if (x >= 1e6) return (x / 1e6).toFixed(x >= 1e7 ? 0 : 1).replace(/\.0$/, '') + 'M';
  if (x >= 1e4) return (x / 1e3).toFixed(x >= 1e5 ? 0 : 1).replace(/\.0$/, '') + 'k';
  return comma(x);
}

/** lamports (string | number | bigint) → "41.27" SOL with up to `dp` decimals, trailing zeros trimmed to 2 */
export function sol(lamports, dp = 2) {
  if (lamports === null || lamports === undefined || lamports === '') return '';
  const l = BigInt(String(lamports));
  const whole = l / 1_000_000_000n;
  const frac = (l % 1_000_000_000n).toString().padStart(9, '0').slice(0, Math.max(dp, 0));
  return dp > 0 ? `${comma(whole)}.${frac}` : comma(whole);
}

/** hash in groups of four with a middle ellipsis: 9f2c 41ab 77e0 c3d1 … 0b6e */
export function hashShort(hex, head = 4, tail = 1) {
  const h = String(hex || '').toLowerCase().replace(/^0x/, '');
  if (!h) return '';
  const quads = h.match(/.{1,4}/g) || [];
  if (quads.length <= head + tail) return quads.join(' ');
  return `${quads.slice(0, head).join(' ')} … ${quads.slice(-tail).join(' ')}`;
}

export const hashGroups = hex => (String(hex || '').toLowerCase().match(/.{1,4}/g) || []).join(' ');

/** middle ellipsis to a max length (monospace fit) */
export function fit(s, max) {
  s = String(s ?? '');
  if (s.length <= max) return s;
  const keep = max - 1;
  const a = Math.ceil(keep * 0.62);
  return s.slice(0, a) + '…' + s.slice(s.length - (keep - a));
}

export const short = (s, a = 4, b = 4) => (s && s.length > a + b + 1 ? `${s.slice(0, a)}…${s.slice(-b)}` : String(s || ''));

/* base58 (Bitcoin alphabet) for pubkeys given as hex or bytes */
const B58 = '123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz';
export function b58(bytes) {
  if (typeof bytes === 'string') bytes = fromHex(bytes);
  let n = 0n;
  for (const b of bytes) n = n * 256n + BigInt(b);
  let out = '';
  while (n > 0n) { out = B58[Number(n % 58n)] + out; n /= 58n; }
  for (const b of bytes) { if (b === 0) out = '1' + out; else break; }
  return out;
}
export function unb58(s) {
  let n = 0n;
  for (const c of s) { const i = B58.indexOf(c); if (i < 0) throw new Error('bad base58'); n = n * 58n + BigInt(i); }
  const out = [];
  while (n > 0n) { out.unshift(Number(n % 256n)); n /= 256n; }
  for (const c of s) { if (c === '1') out.unshift(0); else break; }
  return Uint8Array.from(out);
}

export function fromHex(h) {
  h = String(h || '').replace(/^0x/, '');
  if (h.length % 2 || /[^0-9a-f]/i.test(h)) throw new Error('bad hex');
  const out = new Uint8Array(h.length / 2);
  for (let i = 0; i < out.length; i++) out[i] = parseInt(h.slice(i * 2, i * 2 + 2), 16);
  return out;
}
export const toHex = bytes => Array.from(bytes, b => b.toString(16).padStart(2, '0')).join('');

/** a pubkey that may arrive as base58 or hex → base58 */
export function pk(x) {
  if (!x) return '';
  if (/^[0-9a-f]{64}$/i.test(x)) return b58(fromHex(x));
  return String(x);
}

/** "≈ 3 min" from a slot distance (400 ms per slot), for relative age only, never a clock time */
export function slotsAgo(slots) {
  const s = Math.max(0, Number(slots) || 0) * 0.4;
  if (s < 60) return `${Math.round(s)} s`;
  if (s < 3600) return `${Math.round(s / 60)} min`;
  if (s < 86400) return `${Math.round(s / 3600)} h`;
  return `${Math.round(s / 86400)} d`;
}
