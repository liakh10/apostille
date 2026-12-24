// The one page shell (head, header, footer) every Apostille page is built with. Pages are static HTML; live parts load as
// ES modules from /ui and read /v1/* only. Copy rules: English, no em dashes, no clock times, Grade B always labelled.
import { esc } from './md.mjs';
import { markSVG } from '../ui/mark.js';

export const NAV = [
  ['register', '/register', 'Register'],
  ['census', '/census', 'Census'],
  ['witnesses', '/witnesses', 'Witnesses'],
  ['docs', '/docs', 'Docs'],
  ['developers', '/developers', 'Developers'],
];

const FOOT = [
  ['Watch', [['/register', 'The Register'], ['/census', 'Model census'], ['/witnesses', 'Witnesses and notaries'], ['/status', 'Status']]],
  ['Trust', [['/docs', 'Trust points'], ['/docs#threat-model', 'Threat model'], ['/docs/receipt', 'The receipt, byte by byte'], ['/docs/fidelity', 'Fidelity Fund and faults']]],
  ['Build', [['/developers', 'Developers'], ['/developers#base-url', 'Base URL'], ['/developers#verify-by-cpi', 'Verify by CPI'], ['/developers#mcp', 'MCP server']]],
  ['Record', [['/changelog', 'Changelog'], ['/reports', 'Reports'], ['/docs/fees', 'Fees and tabs'], ['/docs/privacy', 'Privacy']]],
];

/**
 * page: { title, description, nav, body, scripts: [module urls], bodyClass, canonical, og, noindex, head, main }
 * site: { origin, x }
 */
export function shell(page, site) {
  const title = 'Post-Quantum Apostille';
  const desc = page.description || 'Change one base URL, keep your own provider key, and every AI response comes back with a receipt signed twice, once with hashes alone, and anchored on Solana.';
  const url = site.origin + (page.canonical || '/');
  const og = page.og || `${site.origin}/api/card?id=home`;
  const nav = NAV.map(([id, href, label]) => `<a href="${href}"${page.nav === id ? ' aria-current="page"' : ''}>${label}</a>`).join('');
  const scripts = (page.scripts || []).map(s => `<script type="module" src="${s}"></script>`).join('\n');
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover">
<title>${title}</title>
<meta name="description" content="${esc(desc)}">
<link rel="canonical" href="${esc(url)}">
<meta name="theme-color" content="#e3e9e4">
<link rel="icon" href="/favicon.svg" type="image/svg+xml">
<link rel="preconnect" href="https://fonts.googleapis.com">
<link rel="preconnect" href="https://fonts.gstatic.com" crossorigin>
<link rel="stylesheet" href="https://fonts.googleapis.com/css2?family=Darker+Grotesque:wght@600;700;800;900&display=swap">
<link rel="preload" href="/ui/fonts/courier-prime-400.woff2" as="font" type="font/woff2" crossorigin>
<link rel="stylesheet" href="/ui/tokens.css">
<link rel="stylesheet" href="/ui/site.css">
<meta property="og:type" content="website">
<meta property="og:site_name" content="Post-Quantum Apostille">
<meta property="og:title" content="${esc(page.ogTitle || 'Post-Quantum Apostille')}">
<meta property="og:description" content="${esc(desc)}">
<meta property="og:url" content="${esc(url)}">
<meta property="og:image" content="${esc(og)}">
<meta property="og:image:width" content="1200">
<meta property="og:image:height" content="630">
<meta name="twitter:card" content="summary_large_image">
<meta name="twitter:image" content="${esc(og)}">
${page.noindex ? '<meta name="robots" content="noindex">\n' : ''}${page.head || ''}
<script src="/config.js"></script>
<script type="module" src="/ui/app.js"></script>
${scripts}
</head>
<body class="${esc(page.bodyClass || '')}" data-page="${esc(page.nav || '')}">
<a class="skip" href="#main">Skip to content</a>
<header class="top">
  <a class="brand" href="/" aria-label="Post-Quantum Apostille, home">${markSVG({ size: 26 })}<span>Post-Quantum Apostille</span></a>
  <nav class="nav" aria-label="Main">${nav}</nav>
  <div class="links" data-links></div>
</header>
<main id="main" class="${esc(page.main || '')}">
${page.body}
</main>
<footer class="foot">
  <div class="foot-grid">
${FOOT.map(([h, links]) => `    <div><h2>${h}</h2>${links.map(([href, label]) => `<a href="${href}">${label}</a>`).join('')}</div>`).join('\n')}
  </div>
  <p class="foot-line"><span>${markSVG({ size: 18 })}</span>Receipts state what a provider's endpoint returned. Grade B receipts are signed by our server key and say so on every page. The second, hash-based signature covers the receipt; the batch on Solana still rests on Ed25519.</p>
</footer>
</body>
</html>
`;
}
