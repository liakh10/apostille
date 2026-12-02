#!/usr/bin/env node
// Builds the static Apostille site at the repo root from site/pages (app pages), site/docs (trust points, threat model and
// the reference pages), reports/*.md, CHANGELOG.md and the shared shell. Deterministic: same inputs, same bytes.
//   node site/build.mjs            write the pages
//   node site/build.mjs --check    build in memory; fail if a committed page differs, an internal link is dead, or the copy
//                                  breaks a house rule (em dash, Cyrillic, clock time, demo labels)
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { frontMatter, render, esc } from './md.mjs';
import { shell } from './layout.mjs';
import { stampSVG } from '../ui/stamp.js';
import { faviconSVG } from '../ui/mark.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.join(here, '..');
const CHECK = process.argv.includes('--check');
const REPO = 'https://github.com/liakh10/apostille/blob/main/';
const read = p => fs.readFileSync(path.join(ROOT, p), 'utf8');
const exists = p => fs.existsSync(path.join(ROOT, p));

const cfgText = exists('config.js') ? read('config.js') : '';
const cfg = k => (new RegExp(`const ${k}\\s*=\\s*["']([^"']*)["']`).exec(cfgText) || [])[1] || '';
const domain = cfg('DOMAIN').replace(/^https?:\/\//, '').replace(/\/$/, '');
const gateway = cfg('API_BASE').replace(/\/$/, '');
// no domain yet: canonical and preview links stay relative to wherever the site is served; no gateway yet: a placeholder
const vercelHost = (process.env.VERCEL_PROJECT_PRODUCTION_URL || process.env.VERCEL_URL || '').replace(/^https?:\/\//, '').replace(/\/$/, '');
const originHost = domain || vercelHost;
const site = { origin: originHost ? `https://${originHost}` : '', domain, api: gateway || 'https://<gateway>', hasGateway: !!gateway, x: cfg('X') };

if (process.argv.includes('--print-origin')) { console.log(`origin ${site.origin}`); process.exit(0); }
const outputs = new Map();
const emit = (p, s) => outputs.set(p, s);
const pages = new Set(['/', '/v1/openapi.json', '/llms.txt']);   // served by other parts
const route = p => { pages.add(p); };

const subst = s => s
  .replaceAll('{{API}}', site.api.replace(/</g, '&lt;').replace(/>/g, '&gt;'))
  .replaceAll('{{ENVCOPY}}', site.hasGateway ? `<button class="btn-copy" type="button" data-copy="ANTHROPIC_BASE_URL=${site.api}" data-envcopy>Copy</button>` : '<button class="btn-copy" type="button" data-envcopy hidden>Copy</button>')
  .replaceAll('{{SITEHOST}}', site.domain || '')
  .replaceAll('{{DOMAIN}}', site.domain)
  .replaceAll('{{ORIGIN}}', site.origin)
  .replaceAll('{{STAMP_WIDE}}', stampSVG(null, { layout: 'wide', uid: 'sw', host: site.domain }))
  .replaceAll('{{STAMP_TALL}}', stampSVG(null, { layout: 'tall', uid: 'st', host: site.domain }));

/* ------------------------------------------------------------------ app pages */
const PAGE_OUT = { home: 'index.html' };
for (const f of fs.readdirSync(path.join(here, 'pages')).filter(f => f.endsWith('.html')).sort()) {
  const src = fs.readFileSync(path.join(here, 'pages', f), 'utf8');
  const m = /^<!--\s*page\s*(\{[\s\S]*?\})\s*-->\n?/.exec(src);
  const meta = m ? JSON.parse(m[1]) : {};
  const body = subst(m ? src.slice(m[0].length) : src);
  const slug = f.replace(/\.html$/, '');
  const out = PAGE_OUT[slug] || `${slug}.html`;
  route(slug === 'home' ? '/' : `/${slug}`);
  emit(out, shell({ ...meta, body, canonical: meta.canonical || (slug === 'home' ? '/' : `/${slug}`) }, site));
}

/* ------------------------------------------------------------------ docs */
const DOC_DIR = path.join(here, 'docs');
const docs = fs.readdirSync(DOC_DIR).filter(f => f.endsWith('.md')).map(f => {
  const { meta, body } = frontMatter(fs.readFileSync(path.join(DOC_DIR, f), 'utf8'));
  const slug = f.replace(/\.md$/, '');
  return { slug, meta, body, order: Number(meta.order ?? 99), title: meta.title || slug };
}).sort((a, b) => a.order - b.order || a.slug.localeCompare(b.slug));
const docHref = slug => (slug === 'index' ? '/docs' : `/docs/${slug}`);

function linker(fromDir) {
  return href => {
    if (/^(https?:|mailto:|#|\/)/.test(href)) return href;
    const [p, hash = ''] = href.split('#');
    const h = hash ? `#${hash}` : '';
    const norm = path.posix.normalize(path.posix.join(fromDir, p));
    const base = norm.replace(/\.md$/, '');
    if (norm.startsWith('site/docs/')) return docHref(base.slice('site/docs/'.length)) + h;
    if (/^reports\/[\w.-]+$/.test(base)) return `/reports/${base.slice(8)}${h}`;
    if (norm === 'CHANGELOG.md') return `/changelog${h}`;
    return REPO + norm + h;
  };
}

function docAside(current, outline) {
  const list = docs.map(d => `<a href="${docHref(d.slug)}"${d.slug === current ? ' aria-current="page"' : ''}>${esc(d.title)}</a>`).join('');
  const sub = outline.filter(o => o.depth === 2).map(o => `<a href="#${o.id}">${esc(o.text)}</a>`).join('');
  return `<aside><span class="k">Docs</span>${list}${sub ? `<span class="k">On this page</span>${sub}` : ''}</aside>`;
}

for (const d of docs) {
  const r = render(subst(d.body), { link: linker('site/docs'), origin: site.origin });
  const html = r.html.replace(/<ol>(\s*<li><strong>)/, '<ol class="trust-list">$1');
  const url = docHref(d.slug);
  route(url);
  emit(d.slug === 'index' ? 'docs.html' : `docs/${d.slug}.html`, shell({
    nav: 'docs', canonical: url, description: d.meta.description,
    body: `<div class="doc">${docAside(d.slug, r.outline)}<article class="prose">${html}</article></div>`,
  }, site));
}

/* ------------------------------------------------------------------ changelog and reports */
{
  const src = exists('CHANGELOG.md') ? read('CHANGELOG.md') : '# Changelog\n\nNothing yet.\n';
  const r = render(src, { link: linker(''), origin: site.origin });
  route('/changelog');
  emit('changelog.html', shell({ nav: '', canonical: '/changelog', body: `<div class="doc">${docAside('', [])}<article class="prose">${r.html}</article></div>` }, site));
}
{
  const files = exists('reports') ? fs.readdirSync(path.join(ROOT, 'reports')).filter(f => f.endsWith('.md')).sort() : [];
  const items = files.map(f => {
    const { meta, body } = frontMatter(read(`reports/${f}`));
    const r = render(body, { link: linker('reports'), origin: site.origin });
    const slug = f.replace(/\.md$/, '');
    route(`/reports/${slug}`);
    emit(`reports/${slug}.html`, shell({ nav: '', canonical: `/reports/${slug}`, body: `<div class="doc">${docAside('', r.outline)}<article class="prose">${r.html}</article></div>` }, site));
    return { slug, title: meta.title || r.title || slug, summary: meta.summary || '' };
  });
  const list = items.length
    ? `<ul>${items.map(i => `<li><a href="/reports/${i.slug}">${esc(i.title)}</a>${i.summary ? `: ${esc(i.summary)}` : ''}</li>`).join('')}</ul>`
    : '<p class="mute">The first audit and fuzz reports are published here as they land.</p>';
  route('/reports');
  emit('reports.html', shell({ nav: '', canonical: '/reports', body: `<div class="doc">${docAside('', [])}<article class="prose"><h1>Reports</h1><p>Audit findings, fuzz runs and the monthly transparency report. Every finding has an id, a severity, a fix owner and a test that proves it.</p>${list}</article></div>` }, site));
}

/* ------------------------------------------------------------------ static assets */
emit('favicon.svg', faviconSVG());

/* ------------------------------------------------------------------ checks */
const problems = [];
const routable = new Set([...pages, '/r', '/lab']);
for (const [file, html] of outputs) {
  if (!file.endsWith('.html')) continue;
  const text = html.replace(/<script[\s\S]*?<\/script>/g, '').replace(/<style[\s\S]*?<\/style>/g, '').replace(/<[^>]+>/g, ' ');
  if (/—/.test(text)) problems.push(`${file}: em dash in copy`);
  if (/[\u0400-\u04FF]/.test(html)) problems.push(`${file}: Cyrillic in shipped page`);
  if (/\b\d{1,2}:\d{2}\s?(am|pm|utc|UTC)\b/i.test(text)) problems.push(`${file}: clock time in copy`);
  if (/\b(sandbox|demo mode|not on chain yet|coming soon|pre-launch)\b/i.test(text)) problems.push(`${file}: banned label`);
  for (const m of html.matchAll(/href="(\/[^"#?]*)/g)) {
    const u = m[1].replace(/\/$/, '') || '/';
    if (u.startsWith('/ui/') || u.startsWith('/api/') || u === '/favicon.svg' || u.startsWith('/r/')) continue;
    if (!routable.has(u)) problems.push(`${file}: dead link ${u}`);
  }
}

let changed = 0;
for (const [p, s] of outputs) {
  const f = path.join(ROOT, p);
  const cur = fs.existsSync(f) ? fs.readFileSync(f, 'utf8') : null;
  if (cur === s) continue;
  changed++;
  if (CHECK) problems.push(`${p}: differs from the build (run node site/build.mjs)`);
  else { fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, s); }
}
if (problems.length) { console.error([...new Set(problems)].join('\n')); process.exit(1); }
console.log(CHECK ? `site: ${outputs.size} files match, links and copy clean` : `site: ${outputs.size} files, ${changed} written`);
