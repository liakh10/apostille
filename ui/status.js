// /status from /v1/status: one lamp per component, the indexer's slot.
import { status } from './data.js';
import { esc, group } from './fmt.js';

const $ = s => document.querySelector(s);
const LABELS = { log: 'Log store', indexer: 'Indexer', notaries: 'Notaries', witnesses: 'Witness quorum', gateway: 'Gateway', batcher: 'Batch posting', rpc: 'Blockhash sources' };
async function main() {
  const s = await status();
  const ul = $('[data-status]');
  if (!s?.components) {
    $('[data-headline]').textContent = 'The status API is not answering.';
    ul.innerHTML = '<li data-ok="false"><i class="lamp"></i><b>Public API</b><span>no answer from /v1/status</span></li>';
    return;
  }
  const bad = s.components.filter(c => c.ok === false);
  $('[data-headline]').textContent = bad.length ? `${bad.length} part${bad.length > 1 ? 's' : ''} need${bad.length > 1 ? '' : 's'} attention.` : 'Every part is answering.';
  $('[data-slot]').textContent = s.slot ? `As of slot ${group(s.slot)}.` : '';
  ul.innerHTML = s.components.map(c => `<li data-ok="${c.ok === undefined || c.ok === null ? 'unknown' : c.ok}"><i class="lamp"></i><b>${esc(c.label || LABELS[c.id] || c.id)}</b><span>${esc(c.detail || '')}</span></li>`).join('');
}
main();
setInterval(main, 15000);
