#!/usr/bin/env node
// Builds the static Apostille site at the repo root from site/pages (app pages), site/docs (trust points, threat model and
// the reference pages), reports/*.md, CHANGELOG.md and the shared shell. Deterministic: same inputs, same bytes.
//   node site/build.mjs            write the pages
//   node site/build.mjs --check    build in memory; fail if a committed page differs, an internal link is dead, or the copy
//                                  breaks a house rule (em dash, Cyrillic, clock time, demo labels)
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { frontMatter, render, esc, inline } from './md.mjs';
import { shell } from './layout.mjs';
import { publishFinding, filterMarkdown } from './publish-filter.mjs';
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
  // /reports: rendered from the repo at build time (lead's decision 2026-12-02).
  //   audit/findings.json      → /reports/audit   every AP-NN finding with its severity and status, Low and open ones included
  //   audit2/REPORT.md         → /reports/audit2  the independent second audit
  //   fuzz/reports/*.md        → /reports/<name>  the fuzz runs
  //   <part>/reports/*.md, reports/*.md          part test reports, when a part publishes one
  // Every source passes site/publish-filter.mjs first (owner's rule 2026-12-03: the site does not talk about closing the program),
  // so the pages carry no link to the full source files.
  // Ranges like S1–S3 print with a hyphen (house rule: no long dashes in site copy); the source files are not touched.
  const dashFix = t => String(t).replace(/(\w)[–—](\w)/g, '$1-$2').replace(/\s+[–—]\s+/g, '; ').replace(/[–—]/g, '-');
  const items = [];

  if (exists('audit/findings.json')) {
    const reg = JSON.parse(read('audit/findings.json'));
    const F = (reg.findings || []).map(publishFinding).filter(Boolean);
    const SEV = ['Critical', 'High', 'Medium', 'Low', 'Info'];
    const STATUS = {
      open: 'not fixed yet',
      fixed: 'the owning part shipped a fix; the audit has not re-run its test yet',
      verified: 'fixed, and the audit\'s own test confirms it',
      accepted: 'a known limit, kept on purpose and documented',
    };
    const il = t => inline(dashFix(t), { link: linker('audit'), origin: site.origin });
    const count = (k, v) => F.filter(f => f[k] === v).length;
    const sevLine = SEV.filter(v => count('severity', v)).map(v => `${count('severity', v)} ${v}`).join(', ');
    const stLine = Object.keys(STATUS).filter(v => count('status', v)).map(v => `${count('status', v)} ${v}`).join(', ');
    const aid = id => id.toLowerCase();
    const rows = F.map(f => `<tr data-sev="${esc(f.severity.toLowerCase())}" data-st="${esc(f.status)}"><td class="fid"><a href="#${aid(f.id)}">${esc(f.id)}</a></td><td class="fsev">${esc(f.severity)}</td><td class="fst">${esc(f.status)}</td><td class="frd">r${esc(f.round)}</td><td class="ftitle">${il(f.title)}</td><td class="fown">${esc((f.owner || []).join(', '))}</td></tr>`).join('');
    const full = F.map(f => {
      const prog = f.progress && typeof f.progress === 'object' ? Object.entries(f.progress) : [];
      return `<details class="finding" id="${aid(f.id)}"><summary><b>${esc(f.id)}</b><span class="fs" data-sev="${esc(f.severity.toLowerCase())}">${esc(f.severity)}</span><span class="fst">${esc(f.status)}</span><span class="ft">${il(f.title)}</span></summary>`
        + `<dl><dt>Where</dt><dd>${il(f.where || '')}</dd><dt>Owner</dt><dd>${esc((f.owner || []).join(', '))}</dd><dt>Round</dt><dd>${esc(f.round)}</dd></dl>`
        + `<h4>Problem</h4><p>${il(f.problem || '')}</p><h4>Fix</h4><p>${il(f.fix || '')}</p>`
        + (prog.length ? `<h4>Progress by part</h4><ul>${prog.map(([k, v]) => `<li><b>${esc(k)}</b>: ${il(v)}</li>`).join('')}</ul>` : '')
        + `<h4>Proof</h4><ul>${(f.proof || []).map(p => `<li>${il(p)}</li>`).join('')}</ul>`
        + ((f.history || []).length ? `<h4>History</h4><ul class="hist">${f.history.map(h => `<li>${il(h)}</li>`).join('')}</ul>` : '')
        + '</details>';
    }).join('');
    const scale = reg.severity_scale ? `<div class="table"><table><thead><tr><th>Severity</th><th>Means</th></tr></thead><tbody>${Object.entries(reg.severity_scale).map(([k, v]) => `<tr><td>${esc(k)}</td><td>${il(v)}</td></tr>`).join('')}</tbody></table></div>` : '';
    const statusTable = `<div class="table"><table><thead><tr><th>Status</th><th>Means</th></tr></thead><tbody>${Object.entries(STATUS).map(([k, v]) => `<tr><td>${k}</td><td>${esc(v)}</td></tr>`).join('')}</tbody></table></div>`;
    const summary = `${F.length} findings: ${sevLine}; ${stLine}`;
    const body = `<h1 id="audit-findings">Audit findings</h1>`
      + `<p>Every finding the audit has raised against the program, the gateway, the SDK, the log and the examples, with its severity, the parts that own the fix and the test that proves it. Low and open ones included. Round ${esc(reg.round)}, updated ${esc(reg.updated || '')}.</p>`
      + `<p class="report-sum">${esc(summary)}</p>`
      + `<h2 id="findings">Findings</h2><div class="table"><table class="findings"><thead><tr><th>Id</th><th>Severity</th><th>Status</th><th>Round</th><th>Finding</th><th>Owner</th></tr></thead><tbody>${rows}</tbody></table></div>`
      + `<h2 id="scale">Severity and status</h2>${scale}${statusTable}`
      + `<h2 id="in-full">Every finding in full</h2>${full}`;
    route('/reports/audit');
    emit('reports/audit.html', shell({ nav: '', canonical: '/reports/audit', description: `Post-Quantum Apostille audit findings: ${summary}.`, body: `<div class="doc">${docAside('', [{ depth: 2, id: 'findings', text: 'Findings' }, { depth: 2, id: 'scale', text: 'Severity and status' }, { depth: 2, id: 'in-full', text: 'Every finding in full' }])}<article class="prose report">${body}</article></div>` }, site));
    items.push({ slug: 'audit', title: 'Audit findings', summary });
  }

  const mdSources = [];
  const PARTS = ['fuzz', 'program', 'gateway', 'enclave', 'log', 'witness', 'indexer', 'sdk', 'cli', 'mcp'];
  for (const part of PARTS) {
    const dir = `${part}/reports`;
    if (!exists(dir)) continue;
    for (const f of fs.readdirSync(path.join(ROOT, dir)).filter(f => f.endsWith('.md')).sort()) mdSources.push({ dir, f, slug: part === 'fuzz' ? f.replace(/\.md$/, '') : `${part}-${f.replace(/\.md$/, '')}` });
  }
  if (exists('audit2/REPORT.md')) mdSources.push({ dir: 'audit2', f: 'REPORT.md', slug: 'audit2' });
  if (exists('reports')) for (const f of fs.readdirSync(path.join(ROOT, 'reports')).filter(f => f.endsWith('.md')).sort()) mdSources.push({ dir: 'reports', f, slug: f.replace(/\.md$/, '') });
  for (const { dir, f, slug } of mdSources) {
    const { meta, body } = frontMatter(read(`${dir}/${f}`));
    const r = render(dashFix(filterMarkdown(body).md), { link: () => '', origin: site.origin });
    route(`/reports/${slug}`);
    const html = r.html.replace(/<a href="">([\s\S]*?)<\/a>/g, '$1');   // no links into the source files
    emit(`reports/${slug}.html`, shell({ nav: '', canonical: `/reports/${slug}`, description: meta.summary || `${r.title || slug}: Post-Quantum Apostille report.`, body: `<div class="doc">${docAside('', r.outline)}<article class="prose report">${html}</article></div>` }, site));
    items.push({ slug, title: meta.title || r.title || slug, summary: meta.summary || '' });
  }
  const list = items.length
    ? `<ul class="report-list">${items.map(i => `<li><a href="/reports/${i.slug}">${esc(i.title)}</a>${i.summary ? `<span>${esc(i.summary)}</span>` : ''}</li>`).join('')}</ul>`
    : '<p class="mute">The first audit and fuzz reports are published here as they land.</p>';
  route('/reports');
  emit('reports.html', shell({ nav: '', canonical: '/reports', description: 'Post-Quantum Apostille reports: audit findings, the second audit and the fuzz runs.', body: `<div class="doc">${docAside('', [])}<article class="prose"><h1>Reports</h1><p>Audit findings, the independent second audit and the fuzz runs. Every finding has an id, a severity, a fix owner and a test that proves it.</p>${list}</article></div>` }, site));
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
