// Site tests: node --test site/test/
// The stamp and card draw every fixture receipt within bounds; the grade shown is the registered one (audit AP-04); every
// fixture bundle verifies with the SDK; the build is current with clean copy and no dead links; the local server serves every
// route, the per-receipt link preview, the card PNG and the lab without leaking the provider key.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import net from 'node:net';
import { spawn, execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { normalize, stampSVG, fields, stampText, LABELS } from '../../ui/stamp.js';
import { cardSVG } from '../../ui/card.js';
import { SPECIMEN } from '../../ui/specimen.js';
import { publishFinding, filterMarkdown } from '../publish-filter.mjs';
import { prune, PRUNE } from '../prune.mjs';
import os from 'node:os';
import { verifyBundle, encodeFlags } from '../../sdk/dist/index.js';

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '../..');
const fx = JSON.parse(fs.readFileSync(path.join(ROOT, 'site/fixtures/fixture.json'), 'utf8'));
const grades = Object.fromEntries(fx.notaries.map(n => [n.pubkey, n.grade]));
const withGrade = v => ({ ...v, registered_grade: grades[v.receipt.notary] });

test('stamp: every fixture receipt draws in both layouts, ten fields, values within the field width', () => {
  for (const v of fx.receipts) {
    const s = normalize(withGrade(v));
    for (const layout of ['wide', 'tall']) {
      const svg = stampSVG(s, { layout, uid: 't' });
      assert.match(svg, /^<svg [^>]*viewBox="0 0 \d+ \d+"/);
      assert.equal((svg.match(/class="st-v"/g) || []).length, 10);
      assert.doesNotMatch(svg, /undefined|NaN|\[object/);
      const width = layout === 'wide' ? 40 : 35;
      for (const f of fields(s, { width })) assert.ok(f.value.length <= width, `${layout} field ${f.n} "${f.value}" over ${width}`);
    }
  }
});

test('stamp: impressions never cover text (row 9 value ends before the impression in both layouts)', () => {
  const G = { wide: { valueX: 300, char: 21 * .6, witX: 566 }, tall: { valueX: 28, char: 17 * .6, witX: 230 } };
  const views = [...fx.receipts.map(withGrade), SPECIMEN];
  for (const [layout, g] of Object.entries(G)) {
    for (const v of views) {
      const s = normalize(v);
      if (v !== SPECIMEN && !(s.batch && s.batch.cosigns >= s.batch.quorum)) continue;   // no impression drawn
      const f = fields(s, { width: layout === 'wide' ? 40 : 35 })[8];
      assert.ok(g.valueX + f.value.length * g.char < g.witX - 4, `${layout}: "${f.value}" runs under the impression`);
    }
  }
});

test('stamp: the specimen carries no label stamp and no WITNESSED impression; its footer says sample', () => {
  for (const layout of ['wide', 'tall']) {
    const svg = stampSVG(normalize(SPECIMEN), { layout, specimen: true });
    assert.doesNotMatch(svg, /class="st-wit/);   // no second impression of any kind
    assert.doesNotMatch(svg, />WITNESSED</);
    assert.match(svg, /SAMPLE VALUES, NOT A REAL CALL/);
  }
});

test('host: a *.vercel.app deployment address is never printed on a stamp or a card', () => {
  for (const host of ['apostille-sol.vercel.app', 'https://x-y-z.vercel.app/']) {
    const svg = stampSVG(normalize(SPECIMEN), { layout: 'wide', specimen: true, host });
    assert.doesNotMatch(svg, /vercel\.app/);
    assert.match(svg, />\/r\/specimen</);
    assert.doesNotMatch(cardSVG(null, { host }), /vercel\.app/);
    assert.doesNotMatch(cardSVG(SPECIMEN, { specimen: true, host }), /vercel\.app/);
  }
  assert.match(cardSVG(SPECIMEN, { specimen: true, host: 'apostille.example' }), /apostille\.example\/r\/specimen/);
});

test('stamp: the exact model is one line, cut at the edge, the full string kept in a tooltip', () => {
  const v = structuredClone(fx.receipts[0]);
  v.receipt.model_reported = 'meta-llama/llama-4-maverick-17b-128e-instruct-fp8-very-long';
  v.receipt.model_requested = 'meta-llama/llama-4-maverick';
  const f = fields(normalize(v), { width: 35 })[1];
  assert.equal(f.value, v.receipt.model_reported.slice(0, 34) + '\u2026');
  assert.match(stampSVG(normalize(v), { layout: 'tall' }), /<title>meta-llama\/llama-4-maverick-17b-128e-instruct-fp8-very-long \(asked meta-llama\/llama-4-maverick\)<\/title>/);
});

test('stamp: the empty stamp is honest and labelled', () => {
  const svg = stampSVG(null, { layout: 'wide' });
  assert.match(svg, /waiting for the first call/);
  for (const l of LABELS) assert.ok(svg.includes(l.replace(/\(/g, '(')), l);
});

test('stamp: grade comes from the registration, never from the receipt flags (audit AP-04)', () => {
  const v = structuredClone(fx.receipts.find(r => grades[r.receipt.notary] === 'B'));
  v.receipt.flags = encodeFlags({ grade: 'A', salted: true });   // a notary claiming A in its own bits
  const unregistered = normalize(v);
  assert.equal(unregistered.grade, 'B');
  assert.equal(unregistered.claimedGrade, 'A');
  assert.match(stampSVG(unregistered), /GRADE B/);
  assert.match(stampSVG(normalize({ ...v, registered_grade: 'B' })), /NOT SEALED HARDWARE/);
  const a = normalize(withGrade(fx.receipts.find(r => grades[r.receipt.notary] === 'A')));
  assert.match(stampSVG(a), /GRADE A · SEALED HARDWARE/);
});

test('stamp: a batch not yet on chain reads as promised (real API shape: batch with slot null)', () => {
  const v = structuredClone(fx.receipts.find(r => r.batch));
  v.batch.slot = null; v.batch.cosigns = []; v.status = 'promised';
  const s = normalize(v);
  assert.equal(s.batch, null);
  const F = fields(s);
  assert.match(F[5].value, /batch pending/);
  assert.match(F[7].value, /promised/);
  assert.doesNotMatch(stampSVG(s), /WITNESSED/);
});

test('stamp: WITNESSED lands only at quorum; text version carries the ten fields', () => {
  const w = normalize(withGrade(fx.receipts.find(r => r.status === 'witnessed')));
  assert.match(stampSVG(w), /WITNESSED/);
  const b = normalize(withGrade(fx.receipts.find(r => r.status === 'batched')));
  assert.doesNotMatch(stampSVG(b), /WITNESSED/);
  const t = stampText(w);
  assert.equal(t.split('\n').filter(l => /^\s*\d+\. /.test(l)).length, 10);
});

test('card: 1200×630 SVG for a receipt and for the site', () => {
  const v = withGrade(fx.receipts[0]);
  for (const svg of [cardSVG(v), cardSVG(null)]) {
    assert.match(svg, /width="1200" height="630"/);
    assert.doesNotMatch(svg, /undefined|NaN/);
  }
  assert.match(cardSVG(v), new RegExp(`/r/${v.id}`));
});

test('fixture: every bundle verifies with @apostille/sdk (promised or included)', async () => {
  const levels = {};
  const { signFixture, fixturePq } = await import('../fixture-api.mjs');
  const pqKey = (await fixturePq()).pub.toString('hex');
  // each receipt is signed as it is served; every ninth is enough here, and without its second signature none verifies
  for (const v0 of fx.receipts.filter((_, i) => i % 9 === 0)) {
    assert.equal((await verifyBundle(v0, { pqKey })).ok, false);
    const v = await signFixture(v0);
    const r = await verifyBundle(v, { registeredGrade: grades[v.receipt.notary], pqKey });
    assert.ok(r.ok, `${v.id}: ${JSON.stringify(r.checks.filter(c => !c.ok))}`);
    levels[r.level] = (levels[r.level] || 0) + 1;
  }
  assert.ok(levels.included > 0 && levels.promised > 0);
});

test('build: pages are current, copy is clean, no dead links', () => {
  const out = execFileSync(process.execPath, ['site/build.mjs', '--check'], { cwd: ROOT, encoding: 'utf8' });
  assert.match(out, /match, links and copy clean/);
});

test('reports: every audit finding is published (Low and open too) unless it is about closing, the fuzz and audit 2 reports render, sources ship to Vercel', () => {
  const reg = JSON.parse(fs.readFileSync(path.join(ROOT, 'audit/findings.json'), 'utf8'));
  const audit = fs.readFileSync(path.join(ROOT, 'reports/audit.html'), 'utf8');
  for (const f of reg.findings.filter(publishFinding)) {
    assert.match(audit, new RegExp(`id="${f.id.toLowerCase()}"`), `${f.id} has no full entry`);
    assert.match(audit, new RegExp(`data-sev="${f.severity.toLowerCase()}" data-st="${f.status}"><td class="fid"><a href="#${f.id.toLowerCase()}">${f.id}<`), `${f.id} row`);
  }
  for (const p of ['reports/audit.html', 'reports/fuzz.html', 'reports/audit2.html', 'reports.html']) {
    assert.doesNotMatch(fs.readFileSync(path.join(ROOT, p), 'utf8'), /github\.com[^"]*(findings\.json|fuzz\.md|REPORT\.md)/, `${p} links its full source`);
  }
  const index = fs.readFileSync(path.join(ROOT, 'reports.html'), 'utf8');
  assert.match(index, /href="\/reports\/audit"/);
  assert.match(index, /href="\/reports\/fuzz"/);
  assert.match(index, /href="\/reports\/audit2"/);
  const ignore = fs.readFileSync(path.join(ROOT, '.vercelignore'), 'utf8').split('\n').map(l => l.trim());
  assert.ok(['!fuzz/reports/', '!audit/findings.json', '!audit2/REPORT.md'].every(x => ignore.includes(x)), 'the report sources must reach the Vercel build');
  assert.ok(!ignore.includes('fuzz/') && !ignore.includes('audit/') && !ignore.includes('audit2/'), 'a whole-directory ignore cannot be re-included');
});

test('copy: no built page talks about closing the program (owner 2026-12-03)', () => {
  const BAN = /wind-down|wind down|close_config|closing|close the program/i;
  const walk = d => fs.readdirSync(path.join(ROOT, d), { withFileTypes: true }).flatMap(e => e.isDirectory() ? (['docs', 'reports'].includes(e.name) && d === '' ? walk(e.name) : []) : e.name.endsWith('.html') ? [path.join(d, e.name)] : []);
  const pages = walk('');
  assert.ok(pages.includes('reports/fuzz.html') && pages.includes('index.html'));
  for (const p of pages) {
    const m = BAN.exec(fs.readFileSync(path.join(ROOT, p), 'utf8'));
    assert.equal(m, null, `${p}: "${m && m[0]}"`);
  }
});

test('publish filter: a closing section, row, clause, sentence and code line go; the rest stays; ids are not renumbered', () => {
  const src = ['# R', '## Round 2: lives, CPI, wind-down', 'Kept sentence one. The wind-down runs last.', '',
    '| id | what |', '|---|---|', '| X-01 | fine |', '| X-02 | close_config refused |', '| econ | bond exact; wind-down clean |', '',
    '```', 'run a', 'run b # wind-down', '```', '## A2-13 Info: wind-down beats a fault', 'gone', '## A2-14 Medium: kept', 'Related: A2-07 (x), A2-13 (AP-14).'].join('\n');
  const { md, hidden } = filterMarkdown(src);
  assert.deepEqual(hidden.sort(), ['A2-13', 'X-02']);
  assert.match(md, /## Round 2: lives, CPI\n/);
  assert.match(md, /Kept sentence one\.\n/);
  assert.match(md, /\| X-01 \| fine \|/);
  assert.match(md, /\| econ \| bond exact\|/);
  assert.match(md, /run a\n```/);
  assert.match(md, /## A2-14 Medium: kept/);
  assert.match(md, /Related: A2-07 \(x\)\./);
  assert.doesNotMatch(md, /wind-down|close_config|A2-13|X-02|gone/);
  assert.equal(publishFinding({ title: 'Fund drain', where: '', problem: 'p', fix: 'f', proof: ['a'], history: ['r1 closing rule proposed', 'r4 verified'] }).history.length, 1);
  assert.equal(publishFinding({ title: 'wind-down beats a fault', where: '', problem: 'p', fix: 'f', proof: [], history: [] }), null);
});

test('status: a part not started before the program id is set reads idle, never as an incident', () => {
  const src = fs.readFileSync(path.join(ROOT, 'ui/status.js'), 'utf8');
  assert.match(src, /const LAUNCHED = !!cfg\.PROGRAM;/);
  assert.match(src, /LAUNCHED \? 'false' : 'idle'/);
  assert.match(fs.readFileSync(path.join(ROOT, 'config.js'), 'utf8'), /const PROGRAM = "";/);
});

test('config: no domain or gateway we do not own is hardcoded; an unset gateway is a placeholder with no copy button', () => {
  const cfg = fs.readFileSync(path.join(ROOT, 'config.js'), 'utf8');
  const files = ['index.html', 'r.html', 'developers.html', 'witnesses.html', ...fs.readdirSync(path.join(ROOT, 'ui')).filter(f => f.endsWith('.js')).map(f => `ui/${f}`), 'api/card.js', 'api/r.js'];
  for (const f of files) assert.doesNotMatch(fs.readFileSync(path.join(ROOT, f), 'utf8'), /apostille\.ai/, f);
  if (/const API_BASE = ""/.test(cfg)) {
    const home = fs.readFileSync(path.join(ROOT, 'index.html'), 'utf8');
    assert.match(home, /ANTHROPIC_BASE_URL=<i>https:\/\/&lt;gateway&gt;<\/i>/);
    assert.match(home, /data-envcopy hidden/);
    assert.doesNotMatch(home, /data-copy="ANTHROPIC_BASE_URL/);
  }
});

test('specimen: the card says specimen, never sealed; X stays empty until the owner has the account', () => {
  const svg = cardSVG(SPECIMEN, { specimen: true, host: 'example.test' });
  assert.match(svg, /SPECIMEN, NOT A REAL CALL/);
  assert.doesNotMatch(svg, /SEALED AI CALL/);
  assert.match(fs.readFileSync(path.join(ROOT, 'config.js'), 'utf8'), /const X = "";/);
});

test('build: DOMAIN wins, else the Vercel production URL gives absolute canonical and preview links', () => {
  const out = execFileSync(process.execPath, ['-e', `process.env.VERCEL_PROJECT_PRODUCTION_URL='apostille-sol.example';process.argv.push('--print-origin');await import('./site/build.mjs')`], { cwd: ROOT, encoding: 'utf8', env: { ...process.env, VERCEL_PROJECT_PRODUCTION_URL: 'apostille-sol.example' } });
  assert.match(out, /origin https:\/\/apostille-sol\.example/);
});

test('copy: no em dash or Cyrillic in shipped UI code', () => {
  for (const f of fs.readdirSync(path.join(ROOT, 'ui')).filter(f => f.endsWith('.js') || f.endsWith('.css'))) {
    const s = fs.readFileSync(path.join(ROOT, 'ui', f), 'utf8');
    assert.doesNotMatch(s, /—|\\u2014/, `${f}: em dash`);
    assert.doesNotMatch(s, /[Ѐ-ӿ]/, `${f}: Cyrillic`);
  }
});

/* ---------------------------------------------------------------- the local server */
const freePort = () => new Promise(r => { const s = net.createServer().listen(0, '127.0.0.1', () => { const p = s.address().port; s.close(() => r(p)); }); });
const SECRET = 'sk-ant-test-' + 'x'.repeat(24);

async function start(args, env = {}) {
  const port = await freePort();
  const p = spawn(process.execPath, ['site/serve.mjs', '--port', String(port), ...args], { cwd: ROOT, env: { ...process.env, APOSTILLE_CARD_FONT_FETCH: '0', APOSTILLE_GATEWAY: 'http://127.0.0.1:9', APOSTILLE_RPC: 'http://127.0.0.1:9', ...env }, stdio: ['ignore', 'pipe', 'pipe'] });
  let log = '';
  p.stdout.on('data', d => { log += d; });
  p.stderr.on('data', d => { log += d; });
  for (let i = 0; i < 50 && !log.includes('apostille site on'); i++) await new Promise(r => setTimeout(r, 100));
  return { base: `http://127.0.0.1:${port}`, stop: () => p.kill(), log: () => log };
}

test('server (fixtures): routes, receipt preview, card, 404', async t => {
  const s = await start(['--fixtures']);
  t.after(s.stop);
  for (const p of ['/', '/register', '/census', '/witnesses', '/docs', '/docs/receipt', '/docs/fidelity', '/docs/fees', '/docs/privacy', '/developers', '/status', '/changelog', '/reports', '/lab', '/favicon.svg', '/ui/stamp.js', '/sdk/dist/index.js', '/config.js']) {
    const r = await fetch(s.base + p);
    assert.equal(r.status, 200, p);
  }
  const id = fx.receipts.find(r => r.batch).id;
  const page = await (await fetch(`${s.base}/r/${id}`)).text();
  assert.match(page, new RegExp(`og:image" content="[^"]*/api/card\\?id=${id}"`));
  assert.match(page, /data-checks/);
  const card = await fetch(`${s.base}/api/card?id=${id}`);
  assert.equal(card.status, 200);
  assert.equal(card.headers.get('content-type'), 'image/png');
  const png = Buffer.from(await card.arrayBuffer());
  assert.equal(png.readUInt32BE(16), 1200);
  assert.equal(png.readUInt32BE(20), 630);
  assert.equal((await fetch(`${s.base}/api/card?id=nope-0-0`)).status, 404);
  const sp = await fetch(`${s.base}/api/card?id=specimen`);   // the specimen card never touches the API
  assert.equal(sp.status, 200);
  assert.equal(sp.headers.get('content-type'), 'image/png');
  assert.match(await (await fetch(`${s.base}/r/specimen`)).text(), /api\/card\?id=specimen/);
  assert.equal((await fetch(`${s.base}/nowhere`)).status, 404);
  assert.equal((await fetch(`${s.base}/.git/config`)).status, 404);
  assert.equal((await fetch(`${s.base}/node_modules/@resvg/resvg-wasm/package.json`)).status, 404);
  const st = await (await fetch(`${s.base}/v1/stats`)).json();
  assert.ok(st.calls_paid > 0);
});

test('server (real /v1 in-process): answers from the log store, never 5xx on an empty log', async t => {
  const s = await start([], { APOSTILLE_LOG_DIR: path.join(ROOT, 'site/test/.empty-log'), APOSTILLE_INDEXER_STATE: path.join(ROOT, 'site/test/.empty-log/state.json') });
  t.after(s.stop);
  const r = await fetch(`${s.base}/v1/stats`);
  assert.ok(r.status < 500, `status ${r.status}`);
  const rec = await fetch(`${s.base}/v1/receipts`);
  assert.ok(rec.status < 500);
});

test('lab: refuses without a key or with another model; never echoes the provider key', async t => {
  const s = await start(['--fixtures']);
  t.after(s.stop);
  const call = await fetch(`${s.base}/lab/call`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ prompt: 'hi' }) });
  assert.equal(call.status, 412);
  const bad = await fetch(`${s.base}/lab/call`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ prompt: 'hi', model: 'claude-opus-5-5' }) });
  assert.equal(bad.status, 400);
  const k = await start(['--fixtures'], { ANTHROPIC_API_KEY: SECRET });
  t.after(k.stop);
  const h = await (await fetch(`${k.base}/lab/health`)).text();
  assert.ok(!h.includes(SECRET));
  assert.match(h, /"anthropic":true/);
  const down = await fetch(`${k.base}/lab/call`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ prompt: 'hi' }) });
  assert.equal(down.status, 502);   // gateway pointed at a closed port
  assert.ok(!(await down.text()).includes(SECRET));
  assert.ok(!k.log().includes(SECRET));
  const cpi = await fetch(`${k.base}/lab/cpi`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ id: '../../etc' }) });
  assert.equal(cpi.status, 400);
});

test('ship: the build inputs are not served (removed by the last build step on Vercel only), what the functions load stays', () => {
  const cfg = JSON.parse(fs.readFileSync(path.join(ROOT, 'vercel.json'), 'utf8'));
  // devx's step (llms.txt and the skill from config.js) runs between the page build and the prune, which removes docs-src
  assert.match(cfg.buildCommand, /^node site\/build\.mjs && node docs-src\/publish\.mjs && node site\/prune\.mjs --after-build$/);
  const pruned = f => PRUNE.some(p => f === p || f.startsWith(p + '/')) || /^[^/]+\.md$/.test(f) || /^reports\/[^/]+\.md$/.test(f);
  for (const raw of ['CONTRACT.md', 'CHANGELOG.md', 'site/build.mjs', 'site/publish-filter.mjs', 'site/prune.mjs', 'audit/findings.json', 'audit2/REPORT.md', 'fuzz/reports/fuzz.md']) assert.ok(pruned(raw), `${raw} would be served`);
  for (const fn of Object.values(cfg.functions)) for (const g of String(fn.includeFiles || '').replace(/[{}]/g, '').split(',').filter(Boolean)) assert.ok(!pruned(g.split('*')[0].replace(/\/$/, '')) && !pruned(g), `${g} is removed after the build`);
  for (const keep of ['index.html', 'r.html', 'reports/audit.html', 'reports.html', 'docs/index.html', 'ui/stamp.js', 'config.js', 'llms.txt', 'sdk/dist/index.js', 'mcp/core.js', 'api/v1/index.js', 'api/v1/openapi.json', 'program/idl/apostille.json']) assert.ok(!pruned(keep), `${keep} must stay`);

  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'apostille-prune-'));
  const all = ['site/build.mjs', 'audit/findings.json', 'audit2/REPORT.md', 'fuzz/reports/fuzz.md', 'docs-src/developers.md', 'sdk/reports/sdk.md', 'CONTRACT.md', 'CHANGELOG.md', 'reports/extra.md',
    'reports/audit.html', 'index.html', 'llms.txt', 'ui/stamp.js', 'sdk/dist/index.js', 'mcp/core.js', 'api/r.js', 'docs/guide.md.html', 'config.js'];
  for (const f of all) { fs.mkdirSync(path.dirname(path.join(dir, f)), { recursive: true }); fs.writeFileSync(path.join(dir, f), 'x'); }
  assert.equal(prune(dir, { dry: true }).length, 9);
  assert.ok(all.every(f => fs.existsSync(path.join(dir, f))), 'a dry run removed something');
  prune(dir);
  assert.deepEqual(all.filter(f => fs.existsSync(path.join(dir, f))), all.slice(9));
  fs.rmSync(dir, { recursive: true, force: true });
  // from the command line outside Vercel, even with the build flag, nothing goes
  const env = { ...process.env }; delete env.VERCEL;
  assert.match(execFileSync(process.execPath, ['site/prune.mjs', '--after-build'], { cwd: ROOT, encoding: 'utf8', env }), /nothing removed/);
  assert.ok(fs.existsSync(path.join(ROOT, 'site/build.mjs')) && fs.existsSync(path.join(ROOT, 'audit/findings.json')));
});
