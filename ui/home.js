// Home: the stamp fills from the newest receipt, presses again when a new one arrives, and the WITNESSED impression lands
// when its batch reaches quorum. Counters from /v1/stats. Honest states: no receipt yet → the empty stamp says so.
import { latest, receipt, stats, href } from './data.js';
import { normalize, stampSVG } from './stamp.js';
import { SPECIMEN } from './specimen.js';
import { comma, compact, sol, group, slotsAgo } from './fmt.js';

const cfg = window.APOSTILLE || {};
const DOMAIN = cfg.DOMAIN || location.host;
const GATEWAY = (cfg.API_BASE || '').replace(/\/$/, '');
const API = GATEWAY || 'https://<gateway>';
const box = document.querySelector('[data-stamp]');
const reduce = matchMedia('(prefers-reduced-motion: reduce)').matches;

/* ------------------------------------------------------------ one setting */
const ENV = {
  anthropic: ['ANTHROPIC_BASE_URL', API],
  openai: ['OPENAI_BASE_URL', `${API}/openai/v1`],
  openrouter: ['OPENAI_BASE_URL', `${API}/openrouter/v1`],
  'claude-code': ['ANTHROPIC_BASE_URL', `${API}/t/<tab-token>`],
};
document.querySelector('[data-envline]').style.setProperty('--n', String(`ANTHROPIC_BASE_URL=${API}`.length));
for (const b of document.querySelectorAll('[data-env]')) {
  b.addEventListener('click', () => {
    for (const o of document.querySelectorAll('[data-env]')) o.setAttribute('aria-selected', String(o === b));
    const [k, v] = ENV[b.dataset.env];
    const line = document.querySelector('[data-envline]');
    line.innerHTML = `${k}=<i>${v.replace(/</g, '&lt;')}</i>`;
    line.style.setProperty('--n', String(k.length + v.length + 1));
    const btn = document.querySelector('[data-envcopy]');
    btn.dataset.copy = `${k}=${v}`;
    btn.hidden = !GATEWAY;   // a placeholder is never offered for copying
  });
}

/* ------------------------------------------------------------ stamp */
let current = null;   // { id, status, cosigns }
let tipSlot = 0;

function draw(view, { press = false, type = false, land = false, specimen = false } = {}) {
  const s = normalize(view);
  const wide = stampSVG(s, { layout: 'wide', uid: 'hw', host: DOMAIN, specimen });
  const tall = stampSVG(s, { layout: 'tall', uid: 'ht', host: DOMAIN, specimen });
  box.querySelector('.wide').innerHTML = wide;
  box.querySelector('.tall').innerHTML = tall;
  if (press && !reduce) { box.classList.remove('press'); void box.offsetWidth; box.classList.add('press'); }
  if (land && !reduce) for (const w of box.querySelectorAll('.st-wit')) w.classList.add('land');
  if (type && !reduce) typeIn();
  meta(specimen ? null : s);
}

/** the values type in field by field after the press */
function typeIn() {
  const texts = [...box.querySelectorAll('.st-v .st-t')];
  const full = texts.map(t => t.textContent);
  texts.forEach(t => { t.textContent = ''; });
  const total = full.reduce((a, s) => a + s.length, 0) / 2;   // wide + tall run together
  const start = performance.now() + 140;
  const dur = Math.min(1500, 260 + total * 5);
  const frame = now => {
    const k = Math.max(0, Math.min(1, (now - start) / dur));
    let budget = Math.floor(k * total);
    const half = texts.length / 2;
    for (let i = 0; i < half; i++) {
      const n = Math.min(full[i].length, budget);
      texts[i].textContent = full[i].slice(0, n);
      texts[i + half].textContent = full[i + half].slice(0, Math.min(full[i + half].length, Math.round(n * (full[i + half].length / Math.max(1, full[i].length)))));
      budget -= n;
    }
    if (k < 1) requestAnimationFrame(frame);
    else texts.forEach((t, i) => { t.textContent = full[i]; });
  };
  requestAnimationFrame(frame);
}

function meta(s) {
  const el = document.querySelector('[data-meta]');
  if (!s) { el.innerHTML = '<span class="k">Specimen</span><span class="typed">sample values; the first sealed call replaces it</span>'; return; }
  const age = tipSlot && s.afterSlot ? ` · ${slotsAgo(tipSlot - Number(s.afterSlot))} ago` : '';
  const state = s.status === 'witnessed' ? 'witnessed' : s.status === 'batched' ? 'on chain, collecting witnesses' : s.status === 'faulted' ? 'notary faulted' : 'promised, batch pending';
  el.innerHTML = `<span class="k">Newest receipt</span><span class="typed">slot ${group(s.afterSlot)}${age} · ${state}</span><a href="${href(`/r/${encodeURIComponent(s.id)}`)}">Open the receipt</a>`;
}

async function tick() {
  const v = await latest();
  if (!v) {
    // no real receipt yet: the specimen, stamped SPECIMEN (never presented as a call)
    if (!current) { current = { id: 'specimen', status: 'specimen', cosigns: 0 }; draw(SPECIMEN, { press: true, type: true, specimen: true }); }
    return;
  }
  const s = normalize(v);
  const cos = s.batch ? s.batch.cosigns : -1;
  if (!current || current.id !== s.id) {
    current = { id: s.id, status: s.status, cosigns: cos };
    draw(v, { press: true, type: true });
    return;
  }
  if (current.status !== s.status || current.cosigns !== cos) {
    const landed = s.status === 'witnessed' && current.status !== 'witnessed';
    current = { id: s.id, status: s.status, cosigns: cos };
    draw(v, { land: landed });
  }
}

// a promised receipt keeps updating as its batch lands and collects cosigns
async function follow() {
  if (!current || current.status === 'witnessed' || current.id === 'specimen') return;
  const v = await receipt(current.id);
  if (!v || v.__missing) return;
  const s = normalize(v);
  const cos = s.batch ? s.batch.cosigns : -1;
  if (s.status !== current.status || cos !== current.cosigns) {
    const landed = s.status === 'witnessed';
    current = { id: s.id, status: s.status, cosigns: cos };
    draw(v, { land: landed });
  }
}

/* ------------------------------------------------------------ counters */
const set = (k, v) => { const el = document.querySelector(`[data-c="${k}"]`); if (el) el.textContent = v; };
async function counters() {
  const st = await stats();
  if (!st || st.__missing) {
    for (const k of ['calls', 'fund', 'tokens', 'batches', 'witnesses', 'programs', 'tabs', 'faults']) set(k, '–');
    set('calls-sub', 'counters return when the API answers');
    return;
  }
  tipSlot = Number(st.slot) || tipSlot;
  const paid = Number(st.calls_paid) || 0, exempt = Number(st.calls_exempt) || 0;
  document.getElementById('side').classList.toggle('fresh', !(paid + exempt));   // before the first sealed call the counters are all 0: the signature's size stands there instead
  set('calls', comma(paid + exempt));
  set('calls-sub', `${comma(paid)} paid · ${comma(exempt)} free for holders`);
  set('fund', `${sol(st.fidelity_lamports)} SOL`);
  set('tokens', compact(Number(st.tokens_in || 0) + Number(st.tokens_out || 0)));
  set('batches', comma(st.batches));
  set('witnesses', comma(st.witnesses_active));
  set('programs', comma(st.verify_programs));
  set('tabs', comma(st.tabs_open));
  set('faults', comma(st.faults));
  const mini = document.querySelector('[data-mini]');
  mini.textContent = !(paid + exempt) ? `no calls sealed yet \u00b7 fund ${sol(st.fidelity_lamports)} SOL` : `${comma(paid + exempt)} sealed · ${sol(st.fidelity_lamports)} SOL unclaimed`;
  mini.hidden = !(paid + exempt);
}

await tick();
await counters();
setInterval(tick, 4000);
setInterval(follow, 5000);
setInterval(counters, 12000);
