// /status from /v1/status: one lamp per component, the indexer's slot.
// Until the program id is in config.js (PROGRAM), a part that is not answering has simply not been started: it shows as idle, in
// grey. Once the program is deployed, a part that is not answering is down and shows in alarm ink (lead's decision 2026-12-02).
import { status } from './data.js';
import { esc, group } from './fmt.js';

const $ = s => document.querySelector(s);
const cfg = window.APOSTILLE || {};
const LAUNCHED = !!cfg.PROGRAM;
const LABELS = { log: 'Log store', indexer: 'Indexer', notaries: 'Notaries', witnesses: 'Witness quorum', gateway: 'Gateway', batcher: 'Batch posting', rpc: 'Blockhash sources' };
const plural = (n, one, many) => `${n} ${n === 1 ? one : many}`;
function state(c) {
  if (c.ok === true) return 'true';
  if (c.ok === false) return LAUNCHED ? 'false' : 'idle';
  return 'unknown';
}
async function main() {
  const s = await status();
  const ul = $('[data-status]');
  if (!s?.components) {
    $('[data-headline]').textContent = 'The status API is not answering';
    ul.innerHTML = '<li data-ok="false"><i class="lamp"></i><b>Public API</b><span><span class="st">down</span>no answer from /v1/status</span></li>';
    return;
  }
  const rows = s.components.map(c => ({ c, st: state(c) }));
  const n = st => rows.filter(r => r.st === st).length;
  const bad = n('false'), idle = n('idle'), run = n('true');
  $('[data-headline]').textContent = bad ? `${plural(bad, 'part needs', 'parts need')} attention`
    : idle ? `${plural(run, 'part', 'parts')} running, ${idle} idle`
    : 'Every part is answering';
  $('[data-slot]').textContent = s.slot ? `As of slot ${group(s.slot)}.` : '';
  ul.innerHTML = rows.map(({ c, st }) => {
    const tag = st === 'idle' ? '<span class="st">idle</span>' : st === 'false' ? '<span class="st">down</span>' : '';
    return `<li data-ok="${st}"><i class="lamp"></i><b>${esc(c.label || LABELS[c.id] || c.id)}</b><span>${tag}${esc(c.detail || '')}</span></li>`;
  }).join('');
}
main();
setInterval(main, 15000);
