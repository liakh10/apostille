#!/usr/bin/env node
// Local preview of the Apostille site the way Vercel serves it: static files with cleanUrls, the vercel.json rewrites and
// the Node functions under api/ called with the same (req, res). Localhost only.
//   node site/serve.mjs [--port 5893] [--api http://127.0.0.1:5892] [--fixtures]
// /v1/* runs devx's router in-process (api/v1/_http.js over log/.data + indexer/.data, the same code Vercel runs), or is
// proxied with --api <url> (e.g. the API server on 5892). With --fixtures /v1/* answers from site/fixtures/fixture.json instead:
// development only, never deployed.
// /lab/* are the lab harness endpoints (site/lab.mjs): they talk to the local gateway on 5891 and run local scripts.
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { fixtureApi, fixturePq } from './fixture-api.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.join(here, '..');
const arg = (k, d) => { const i = process.argv.indexOf(k); return i > 0 ? process.argv[i + 1] : d; };
const port = Number(arg('--port', 5893));
const API = (arg('--api', process.env.APOSTILLE_API || '') || '').replace(/\/$/, '');
const FIXTURES = process.argv.includes('--fixtures');

const TYPES = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.mjs': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.svg': 'image/svg+xml', '.png': 'image/png', '.jpg': 'image/jpeg', '.woff2': 'font/woff2', '.ttf': 'font/ttf', '.json': 'application/json', '.wasm': 'application/wasm', '.md': 'text/plain; charset=utf-8', '.txt': 'text/plain; charset=utf-8' };
const vercel = JSON.parse(fs.readFileSync(path.join(ROOT, 'vercel.json'), 'utf8'));

function compile(src) {
  const names = [];
  const re = '^' + src.replace(/[.+?^${}()|[\]\\]/g, '\\$&').replace(/\/:(\w+)\*/g, (_, n) => { names.push(n); return '(?:/(.*))?'; }).replace(/:(\w+)\*/g, (_, n) => { names.push(n); return '(.*)'; }).replace(/:(\w+)/g, (_, n) => { names.push(n); return '([^/]+)'; }) + '/?$';
  return { re: new RegExp(re), names };
}
const rewrites = (vercel.rewrites || []).map(r => ({ ...compile(r.source), dest: r.destination }));
function rewrite(pathname) {
  for (const r of rewrites) {
    const m = r.re.exec(pathname);
    if (!m) continue;
    let d = r.dest;
    r.names.forEach((n, i) => { d = d.replaceAll(`:${n}*`, m[i + 1] ?? '').replaceAll(`:${n}`, m[i + 1] ?? ''); });
    return d;
  }
  return null;
}

function staticFile(p) {
  let rel;
  try { rel = decodeURIComponent(p); } catch { return null; }
  const f = path.normalize(path.join(ROOT, rel));
  if (!f.startsWith(ROOT + path.sep) && f !== ROOT) return null;
  if (/\/(node_modules|\.git|\.vercel|\.data)(\/|$)/.test(f) || /\/\.[^/]+$/.test(f)) return null;
  for (const t of [f, f + '.html', path.join(f, 'index.html')]) if (fs.existsSync(t) && fs.statSync(t).isFile()) return t;
  return null;
}

function apiFile(p) {
  const f = path.join(ROOT, p.replace(/\/$/, ''));
  for (const c of [f + '.js', path.join(f, 'index.js')]) if (c.startsWith(path.join(ROOT, 'api')) && fs.existsSync(c)) return c;
  return null;
}

/** Vercel-style helpers on res */
function decorate(req, res, url) {
  req.query = Object.fromEntries(url.searchParams);
  res.status = c => { res.statusCode = c; return res; };
  res.json = o => { if (!res.getHeader('content-type')) res.setHeader('content-type', 'application/json'); res.end(JSON.stringify(o)); return res; };
  res.send = b => { res.end(b); return res; };
}

let v1 = null;
async function proxyV1(req, res, url) {
  if (FIXTURES) return fixtureApi(url, res, req);
  if (!API) {
    v1 ||= Promise.all([import(pathToFileURL(path.join(ROOT, 'api/v1/_http.js')).href), import(pathToFileURL(path.join(ROOT, 'api/v1/_source.js')).href)])
      .then(([h, s]) => ({ serve: h.serveV1, source: s.sourceFromEnv(process.env) }));
    const { serve, source } = await v1;
    return serve(req, res, source);
  }
  try {
    const r = await fetch(API + url.pathname + url.search, { method: req.method, headers: { accept: 'application/json' }, signal: AbortSignal.timeout(8000) });
    res.writeHead(r.status, { 'content-type': r.headers.get('content-type') || 'application/json', 'cache-control': 'no-store' });
    res.end(Buffer.from(await r.arrayBuffer()));
  } catch {
    res.writeHead(502, { 'content-type': 'application/json' });
    res.end(JSON.stringify({ error: `the local API at ${API} is not answering (start it, or run serve.mjs --fixtures)` }));
  }
}

let lab = null;
async function labRoute(req, res, url) {
  lab ||= await import(pathToFileURL(path.join(here, 'lab.mjs')).href);
  return lab.handle(req, res, url, { root: ROOT });
}

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, `http://localhost:${port}`);
  let p = url.pathname;
  try {
    if (p.startsWith('/v1/')) return await proxyV1(req, res, url);
    if (p.startsWith('/lab/')) return await labRoute(req, res, url);
    const rw = rewrite(p);
    let target = url;
    if (rw) { target = new URL(rw, url); for (const [k, v] of url.searchParams) if (!target.searchParams.has(k)) target.searchParams.set(k, v); p = target.pathname; }
    if (p.startsWith('/api/')) {
      const f = apiFile(p);
      if (!f) { res.writeHead(404); return res.end('no such function'); }
      const mod = await import(pathToFileURL(f).href + `?t=${fs.statSync(f).mtimeMs}`);
      decorate(req, res, target);
      return await (mod.default || mod.handler)(req, res);
    }
    if (FIXTURES && p === '/config.js') {
      const key = (await fixturePq()).pub.toString('hex');
      res.writeHead(200, { 'content-type': TYPES['.js'], 'cache-control': 'no-store' });
      return res.end(fs.readFileSync(path.join(ROOT, 'config.js'), 'utf8').replace('const PQ_KEY = "";', `const PQ_KEY = "${key}";`));
    }
    const f = staticFile(p === '/' ? '/index.html' : p);
    if (!f) {
      const nf = path.join(ROOT, '404.html');
      res.writeHead(404, { 'content-type': TYPES['.html'] });
      return res.end(fs.existsSync(nf) ? fs.readFileSync(nf) : 'not found');
    }
    res.writeHead(200, { 'content-type': TYPES[path.extname(f)] || 'application/octet-stream', 'cache-control': 'no-store' });
    fs.createReadStream(f).pipe(res);
  } catch (e) {
    console.error(e);
    if (!res.headersSent) res.writeHead(500, { 'content-type': 'text/plain' });
    res.end('server error');
  }
});
server.listen(port, '127.0.0.1', () => console.log(`apostille site on http://127.0.0.1:${port}${FIXTURES ? ' (fixtures)' : ` (API ${API})`}`));
