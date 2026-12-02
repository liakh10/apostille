// Shared page behaviour: the header link row (X + CA chip), copy buttons, fixture-mode links.
import { FIXTURE } from './data.js';

const cfg = window.APOSTILLE || {};
const X_ICON = '<svg viewBox="0 0 24 24" aria-hidden="true"><path fill="currentColor" d="M17.75 3h3.07l-6.7 7.66L22 21h-6.17l-4.83-6.32L5.47 21H2.4l7.17-8.2L2 3h6.33l4.37 5.77zm-1.08 16.2h1.7L7.4 4.7H5.57z"/></svg>';

export async function copy(text, btn) {
  try {
    await navigator.clipboard.writeText(text);
  } catch {
    const t = document.createElement('textarea');
    t.value = text; t.style.position = 'fixed'; t.style.opacity = '0';
    document.body.appendChild(t); t.select(); document.execCommand('copy'); t.remove();
  }
  if (btn) {
    const was = btn.textContent;
    btn.textContent = 'Copied'; btn.classList.add('done');
    setTimeout(() => { btn.textContent = was; btn.classList.remove('done'); }, 1400);
  }
}

function links() {
  const box = document.querySelector('[data-links]');
  if (!box) return;
  const parts = [];
  if (cfg.X) parts.push(`<a class="ico" href="${cfg.X}" target="_blank" rel="noopener" aria-label="Apostille on X">${X_ICON}</a>`);
  const ca = String(cfg.CA || '').trim();
  if (!ca || ca.toUpperCase() === 'SOON') parts.push('<span class="ca soon"><span class="k">$APOSTILLE</span><b>SOON</b></span>');
  else parts.push(`<span class="ca"><span class="k">$APOSTILLE</span><code>${ca.slice(0, 4)}…${ca.slice(-4)}</code><button class="btn-copy" type="button" data-copy="${ca}" aria-label="Copy the contract address">Copy</button></span>`);
  box.innerHTML = parts.join('');
}

document.addEventListener('click', e => {
  const b = e.target.closest('[data-copy]');
  if (b) { copy(b.dataset.copy, b); return; }
  const c = e.target.closest('.code-copy');
  if (c) copy(c.parentElement.querySelector('code').textContent, c);
});

links();

// while developing with ?fixture, keep internal links in fixture mode
if (FIXTURE) {
  for (const a of document.querySelectorAll('a[href^="/"]')) {
    const u = a.getAttribute('href');
    if (!u.includes('fixture')) a.setAttribute('href', `${u.split('#')[0]}${u.includes('?') ? '&' : '?'}fixture${u.includes('#') ? '#' + u.split('#')[1] : ''}`);
  }
}

// ?theme=light|dark pins the theme (checks and screenshots); otherwise the system decides
{
  const t = new URLSearchParams(location.search).get('theme');
  if (t === 'light' || t === 'dark') document.documentElement.dataset.theme = t;
}
