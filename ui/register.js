// The Register: live feed of sealed calls (newest first) and the batches landing with their cosigns.
import { receipts, batches, href } from './data.js';
import { normalize } from './stamp.js';
import { esc, group, comma, short, fit } from './fmt.js';

const $ = s => document.querySelector(s);
let provider = '';
let next = null;
let seen = new Set();
const STATE = { promised: 'promised', batched: 'on chain', witnessed: 'witnessed', faulted: 'faulted' };

function row(v, fresh) {
  const s = normalize(v);
  const asked = s.modelRequested && s.modelRequested !== s.modelReported ? `<span class="asked">asked ${esc(s.modelRequested)}</span>` : '';
  const pub = v.published ? `<span class="asked">published</span>` : '';
  const grade = s.grade === 'B' ? '<span class="pill b" title="signed by our server key, not sealed hardware">B</span>' : `<span class="pill a">${esc(s.grade)}</span>`;
  const st = s.fault ? '<span class="pill fault">fault</span>' : esc(STATE[s.status] || s.status);
  return `<tr${fresh ? ' class="new"' : ''}><td data-c="hide">${group(s.afterSlot)}</td><td>${esc(s.provider)}</td>`
    + `<td class="wrap"><span class="model">${esc(fit(s.modelReported, 44))}</span>${asked}${pub}</td>`
    + `<td class="num">${comma(s.usageIn)} / ${comma(s.usageOut)}</td><td>${grade}</td><td>${st}</td>`
    + `<td><a href="${href(`/r/${encodeURIComponent(s.id)}`)}">${esc(short(s.id, 6, 6))}</a></td></tr>`;
}

async function load(reset) {
  const r = await receipts({ limit: 40, provider: provider || undefined });
  const body = $('[data-feed]');
  if (!r || r.__missing) { if (reset) body.innerHTML = '<tr><td colspan="7" class="empty">The API is not answering right now.</td></tr>'; return; }
  if (reset) {
    seen = new Set(r.items.map(v => v.id));
    body.innerHTML = r.items.length ? r.items.map(v => row(v)).join('') : '<tr><td colspan="7" class="empty">No sealed calls yet. The first one appears here the moment the gateway answers it.</td></tr>';
    next = r.next;
    $('[data-older]').hidden = !next;
    return;
  }
  const fresh = r.items.filter(v => !seen.has(v.id));
  if (!fresh.length) return;
  fresh.forEach(v => seen.add(v.id));
  if (body.querySelector('.empty')) body.innerHTML = '';
  body.insertAdjacentHTML('afterbegin', fresh.map(v => row(v, true)).join(''));
}

async function older() {
  if (!next) return;
  const r = await receipts({ limit: 40, before: next, provider: provider || undefined });
  if (!r?.items) return;
  r.items.forEach(v => seen.add(v.id));
  $('[data-feed]').insertAdjacentHTML('beforeend', r.items.map(v => row(v)).join(''));
  next = r.next;
  $('[data-older]').hidden = !next;
}

async function loadBatches() {
  const r = await batches(12);
  const ul = $('[data-batches]');
  if (!r?.items) { ul.innerHTML = '<li class="empty">The API is not answering right now.</li>'; return; }
  if (!r.items.length) { ul.innerHTML = '<li class="empty">No batch on chain yet.</li>'; return; }
  ul.innerHTML = r.items.map(b => {
    const n = (b.cosigns || []).length, q = b.quorum || 3;
    const dots = Array.from({ length: Math.max(q, Math.min(7, n)) }, (_, i) => `<i class="${i < n ? 'on' : ''}"></i>`).join('');
    return `<li><div class="row1"><span>Batch ${group(b.seq)}</span><span>${comma(b.size)} calls</span></div>`
      + `<div class="row2">${b.slot ? `slot ${group(b.slot)}` : 'closed, posting next'} · notary ${esc(short(b.notary, 4, 4))}</div>`
      + `<div class="row2">${n >= q ? 'witnessed' : 'collecting cosigns'}<span class="dots" aria-label="${n} cosigns">${dots}</span></div></li>`;
  }).join('');
}

for (const b of document.querySelectorAll('[data-p]')) {
  b.addEventListener('click', () => {
    provider = b.dataset.p;
    for (const o of document.querySelectorAll('[data-p]')) o.setAttribute('aria-pressed', String(o === b));
    load(true);
  });
}
$('[data-older]').addEventListener('click', older);

await Promise.all([load(true), loadBatches()]);
setInterval(() => load(false), 4000);
setInterval(loadBatches, 10000);
