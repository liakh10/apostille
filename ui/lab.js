// The lab page: plain harness over site/lab.mjs (local only). Shows the stack, seals one call through the local gateway,
// fills the stamp, follows the receipt until its batch lands and is co-signed, then runs the CPI check and the fault drill.
import { normalize, stampSVG } from './stamp.js';
import { esc, group } from './fmt.js';

const $ = s => document.querySelector(s);
const log = (...a) => { const el = $('[data-log]'); el.textContent += `\n${a.map(x => typeof x === 'string' ? x : JSON.stringify(x, null, 1)).join(' ')}`; el.scrollTop = el.scrollHeight; };
const DOMAIN = (window.APOSTILLE || {}).DOMAIN || location.host;
let current = null, follow = null;

async function j(url, init) {
  const r = await fetch(url, init);
  let b = null;
  try { b = await r.json(); } catch { /* none */ }
  return { ok: r.ok, status: r.status, body: b };
}

async function health() {
  const r = await j('/lab/health');
  const ul = $('[data-health]');
  if (!r.ok) { ul.innerHTML = '<li data-ok="false"><i class="lamp"></i><b>Lab server</b><span>the lab routes answer only on node site/serve.mjs</span></li>'; return; }
  const h = r.body;
  const row = (ok, name, detail) => `<li data-ok="${ok}"><i class="lamp"></i><b>${esc(name)}</b><span>${esc(detail)}</span></li>`;
  ul.innerHTML = [
    row(h.gateway.ok, 'Gateway', h.gateway.ok ? `${h.gateway.url} · notary ${h.notary?.notary || h.notary?.pubkey || ''} · grade ${h.notary?.grade ?? '?'}` : `${h.gateway.url}: ${JSON.stringify(h.gateway.detail)}`),
    row(h.api.ok, 'Log and API', h.api.ok ? `${h.api.detail.calls_logged ?? 0} calls logged · ${h.api.detail.batches ?? 0} batches` : String(h.api.detail)),
    row(h.chain.ok, 'Local validator', h.chain.ok ? `${h.chain.rpc} · slot ${group(h.chain.slot)}` : `${h.chain.rpc} not answering`),
    row(h.key.anthropic, 'Provider key', h.key.anthropic ? 'in the lab server environment' : 'set ANTHROPIC_API_KEY for serve.mjs'),
    row(h.hooks.cpi, 'CPI hook', h.hooks.cpi ? 'program/test/lab-cpi.mjs' : 'waiting for program/test/lab-cpi.mjs'),
    row(h.hooks.fault, 'Fault drill hook', h.hooks.fault ? 'log/bin/drill.mjs' : 'waiting for log/bin/drill.mjs'),
  ].join('');
}

function draw(view, press) {
  const s = normalize(view);
  const box = $('[data-stamp]');
  box.querySelector('.wide').innerHTML = stampSVG(s, { layout: 'wide', uid: 'lw', host: DOMAIN });
  box.querySelector('.tall').innerHTML = stampSVG(s, { layout: 'tall', uid: 'lt', host: DOMAIN });
  if (press) { box.classList.remove('press'); void box.offsetWidth; box.classList.add('press'); }
  $('[data-meta]').innerHTML = `<span class="k">Receipt</span><span class="typed">${esc(s.status)}</span><a href="/r/${encodeURIComponent(s.id)}">Open the receipt</a>`;
}

async function track(id) {
  clearInterval(follow);
  let last = '';
  follow = setInterval(async () => {
    const r = await j(`/lab/receipt/${encodeURIComponent(id)}`);
    if (!r.ok) return;
    const v = r.body.view;
    const key = `${r.body.source}:${v.status}:${(v.batch?.cosigns || []).length}`;
    if (key === last) return;
    last = key;
    draw(v, false);
    log(`receipt ${id}: ${v.status}${v.batch?.slot ? `, batch ${v.batch.seq} at slot ${v.batch.slot}` : ''}, ${(v.batch?.cosigns || []).length} cosigns (from ${r.body.source})`);
    if (v.batch?.slot) $('[data-cpi]').disabled = false;
    if (v.status === 'witnessed' || v.status === 'faulted') clearInterval(follow);
  }, 2000);
}

$('[data-call]').addEventListener('submit', async e => {
  e.preventDefault();
  const f = new FormData(e.currentTarget);
  log('sealing a call through the local gateway');
  const r = await j('/lab/call', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ prompt: f.get('prompt'), model: f.get('model'), publish: !!f.get('publish') }) });
  if (!r.ok) { log(`refused: ${r.body?.error || r.status}`); return; }
  const id = r.body.apostille['apostille-id'];
  log(`HTTP ${r.body.status} in ${r.body.ms} ms`, r.body.apostille);
  const text = r.body.body?.content?.map(c => c.text || '').join('') ?? JSON.stringify(r.body.body);
  log(`answer: ${text}`);
  if (!id) { log('no Apostille-Id: unsealed (passthrough or error)'); return; }
  current = id;
  const first = await j(`/lab/receipt/${encodeURIComponent(id)}`);
  if (first.ok) draw(first.body.view, true);
  track(id);
});

$('[data-cpi]').addEventListener('click', async () => {
  if (!current) return;
  log(`verify by CPI (example consumer) for ${current}`);
  const r = await j('/lab/cpi', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ id: current }) });
  log(r.ok ? 'CPI returned' : `CPI hook: ${r.status}`, r.body);
});

$('[data-fault]').addEventListener('click', async () => {
  log('fault drill: a deliberately wrong batch, then prove_omission');
  const r = await j('/lab/fault', { method: 'POST' });
  log(r.ok ? 'drill finished' : `drill hook: ${r.status}`, r.body);
});

// the lab is a local harness: on any deployed host it says so and makes no requests
const LOCAL = /^(127\.0\.0\.1|localhost|\[::1\])$/.test(location.hostname);
if (LOCAL) {
  health();
  setInterval(health, 10000);
} else {
  $('[data-health]').innerHTML = '<li data-ok="unknown"><i class="lamp"></i><b>Local harness</b><span>run node site/serve.mjs and open it on 127.0.0.1</span></li>';
  for (const b of document.querySelectorAll('[data-call] button')) b.disabled = true;
  $('[data-log]').textContent = 'Local harness: run node site/serve.mjs, then open http://127.0.0.1:5893/lab';
}
