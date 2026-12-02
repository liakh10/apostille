// GET /api/card?id=<receipt id> → 1200×630 PNG of the receipt's stamp (OG image, "Card image" download). id=home (or none)
// → the site card. The SVG is ui/card.js; resvg (wasm) rasterises it. Reads the receipt from this deployment's /v1 only.
// Fonts: Courier Prime ships in api/_card (OFL); Darker Grotesque is fetched once per instance from Google Fonts (OFL) and
// falls back to Courier Prime when it cannot be fetched, so a card always renders.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';
import { cardSVG, SPECIMEN } from '../ui/card.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.join(here, '..');
const require = createRequire(import.meta.url);
let ready = null;
let fonts = null;

async function init() {
  const { initWasm } = require('@resvg/resvg-wasm');
  const wasm = fs.readFileSync(require.resolve('@resvg/resvg-wasm/index_bg.wasm'));
  await initWasm(wasm);
}

async function loadFonts() {
  const list = [
    fs.readFileSync(path.join(here, '_card/courier-prime-400.ttf')),
    fs.readFileSync(path.join(here, '_card/courier-prime-700.ttf')),
  ];
  const local = path.join(here, '_card/darker-grotesque-900.ttf');
  if (fs.existsSync(local)) {
    for (const w of [800, 900]) { const f = path.join(here, `_card/darker-grotesque-${w}.ttf`); if (fs.existsSync(f)) list.push(fs.readFileSync(f)); }
  } else if (process.env.APOSTILLE_CARD_FONT_FETCH !== '0') {
    try {
      // Google serves TrueType to a plain client; two weights used by the card
      const css = await (await fetch('https://fonts.googleapis.com/css2?family=Darker+Grotesque:wght@800;900', { headers: { 'user-agent': 'apostille-card' }, signal: AbortSignal.timeout(4000) })).text();
      for (const u of [...css.matchAll(/url\((https:[^)]+\.ttf)\)/g)].map(m => m[1])) {
        const r = await fetch(u, { signal: AbortSignal.timeout(4000) });
        if (r.ok) list.push(Buffer.from(await r.arrayBuffer()));
      }
    } catch { /* fallback below */ }
  }
  return list;
}

async function receipt(req, id) {
  const proto = req.headers['x-forwarded-proto'] || 'http';
  const host = req.headers['x-forwarded-host'] || req.headers.host;
  const base = process.env.APOSTILLE_API || `${proto}://${host}`;
  try {
    const r = await fetch(`${base}/v1/receipts/${encodeURIComponent(id)}`, { signal: AbortSignal.timeout(6000) });
    if (!r.ok) return null;
    const v = await r.json();
    try {
      const n = await (await fetch(`${base}/v1/notaries`, { signal: AbortSignal.timeout(4000) })).json();
      v.registered_grade = (n.items || []).find(x => x.pubkey === v.receipt?.notary)?.grade;
    } catch { /* stamp falls back to B */ }
    return v;
  } catch {
    return null;
  }
}

/** the configured domain, else the host this deployment answers on */
function domain(req) {
  let d = '';
  try { d = (/const DOMAIN\s*=\s*"([^"]*)"/.exec(fs.readFileSync(path.join(ROOT, 'config.js'), 'utf8')) || [])[1] || ''; } catch { /* none */ }
  return d || String(req.headers['x-forwarded-host'] || req.headers.host || '');
}

export default async function handler(req, res) {
  const id = String(req.query?.id || 'home').slice(0, 128);
  if (id !== 'home' && !/^[A-Za-z0-9._:-]+$/.test(id)) { res.statusCode = 400; return res.end('bad id'); }
  ready ||= init();
  fonts ||= loadFonts();
  await ready;
  const specimen = id === 'specimen';
  const view = id === 'home' ? null : specimen ? SPECIMEN : await receipt(req, id);
  if (id !== 'home' && !view) { res.statusCode = 404; res.setHeader('content-type', 'text/plain'); return res.end('unknown receipt'); }
  const svg = cardSVG(view, { host: domain(req), specimen });
  const { Resvg } = require('@resvg/resvg-wasm');
  const fontBuffers = await fonts;
  const r = new Resvg(svg, { fitTo: { mode: 'width', value: 1200 }, font: { fontBuffers, defaultFontFamily: 'Courier Prime', loadSystemFonts: false } });
  const png = r.render().asPng();
  res.statusCode = 200;
  res.setHeader('content-type', 'image/png');
  // a receipt's card changes only while its batch lands and collects cosigns
  res.setHeader('cache-control', specimen || (view && view.status === 'witnessed') ? 'public, max-age=3600, s-maxage=86400' : 'public, max-age=30, s-maxage=60');
  res.end(Buffer.from(png));
}
