// /r/:id (vercel.json rewrite → /api/r?id=:id): the static receipt page with per-receipt link preview tags, so a receipt
// link posted on X unfurls as its own stamp card (/api/card?id=). The page itself reads the receipt from /v1 in the browser.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
let page = null;
const esc = s => String(s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

export default function handler(req, res) {
  page ||= fs.readFileSync(path.join(ROOT, 'r.html'), 'utf8');
  const id = String(req.query?.id || '').slice(0, 128);
  if (!/^[A-Za-z0-9._:-]+$/.test(id)) {
    res.statusCode = 404;
    res.setHeader('content-type', 'text/html; charset=utf-8');
    return res.end(page);
  }
  const canon = /<link rel="canonical" href="([^"]*)\/r">/.exec(page);
  // a configured domain is baked into the page; without one, previews point at the host that served this request
  const origin = canon && canon[1] ? canon[1] : `${req.headers['x-forwarded-proto'] || 'https'}://${req.headers['x-forwarded-host'] || req.headers.host || ''}`;
  const url = `${origin}/r/${encodeURIComponent(id)}`;
  const card = `${origin}/api/card?id=${encodeURIComponent(id)}`;
  const html = page
    .replace(/<link rel="canonical" href="[^"]*">/, `<link rel="canonical" href="${esc(url)}">`)
    .replace(/<meta property="og:url" content="[^"]*">/, `<meta property="og:url" content="${esc(url)}">`)
    .replace(/<meta property="og:title" content="[^"]*">/, `<meta property="og:title" content="Post-Quantum Apostille ${esc(id)}">`)
    .replace(/<meta property="og:image" content="[^"]*">/, `<meta property="og:image" content="${esc(card)}">`)
    .replace(/<meta name="twitter:image" content="[^"]*">/, `<meta name="twitter:image" content="${esc(card)}">`);
  res.statusCode = 200;
  res.setHeader('content-type', 'text/html; charset=utf-8');
  res.setHeader('cache-control', 'public, max-age=60, s-maxage=300');
  res.end(html);
}
