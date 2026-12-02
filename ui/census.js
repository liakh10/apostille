// The model census: one row per exact reported model, grouped by provider, bars by calls (one hue: magnitude only).
import { census } from './data.js';
import { esc, comma, compact } from './fmt.js';

const $ = s => document.querySelector(s);
const NAMES = { anthropic: 'Anthropic', openai: 'OpenAI', google: 'Google', xai: 'xAI', openrouter: 'OpenRouter' };

async function draw(win) {
  const box = $('[data-census]');
  const c = await census(win);
  if (!c || c.__missing || !Array.isArray(c.rows)) { box.innerHTML = '<p class="empty">The API is not answering right now.</p>'; $('[data-total]').textContent = ''; return; }
  if (!c.rows.length) { box.innerHTML = '<p class="empty">No sealed calls in this window yet.</p>'; $('[data-total]').textContent = ''; return; }
  const total = c.rows.reduce((a, r) => a + Number(r.calls || 0), 0);
  const max = Math.max(...c.rows.map(r => Number(r.calls || 0)));
  $('[data-total]').textContent = `${comma(total)} calls · ${c.rows.length} exact models`;
  const groups = {};
  for (const r of c.rows) (groups[r.provider] ||= []).push(r);
  const order = Object.entries(groups).sort((a, b) => b[1].reduce((x, r) => x + r.calls, 0) - a[1].reduce((x, r) => x + r.calls, 0));
  box.innerHTML = order.map(([p, rows]) => {
    const sum = rows.reduce((x, r) => x + Number(r.calls || 0), 0);
    return `<div class="cg"><div class="cg-head"><span class="k">${esc(NAMES[p] || p)}</span><span class="typed mute">${comma(sum)} · ${(100 * sum / total).toFixed(1)}%</span></div>`
      + rows.sort((a, b) => b.calls - a.calls).map(r => {
        const asked = (r.model_requested || []).filter(m => m !== r.model_reported);
        const tip = `${r.model_reported}: ${comma(r.calls)} calls, ${comma(r.tokens_in)} tokens in, ${comma(r.tokens_out)} out${asked.length ? `; asked as ${asked.join(', ')}` : ''}`;
        return `<div class="crow" title="${esc(tip)}" tabindex="0"><div class="cm"><b>${esc(r.model_reported)}</b>${asked.length ? `<span>asked as ${esc(asked.join(', '))}</span>` : ''}</div>`
          + `<div class="cbar"><i style="width:${Math.max(.6, 100 * r.calls / max).toFixed(2)}%"></i></div>`
          + `<div class="cn"><b>${comma(r.calls)}</b><span>${compact(Number(r.tokens_in) + Number(r.tokens_out))} tok</span></div></div>`;
      }).join('') + '</div>';
  }).join('');
}

for (const b of document.querySelectorAll('[data-w]')) {
  b.addEventListener('click', () => {
    for (const o of document.querySelectorAll('[data-w]')) o.setAttribute('aria-pressed', String(o === b));
    draw(b.dataset.w);
  });
}
draw('day');
setInterval(() => draw(document.querySelector('[data-w][aria-pressed="true"]').dataset.w), 30000);
