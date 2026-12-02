// Notaries and witnesses from /v1/notaries and /v1/witnesses (indexer state, no account scans).
import { notaries, witnesses } from './data.js';
import { esc, group, comma, sol, short } from './fmt.js';

const $ = s => document.querySelector(s);
const STATUS = { proposed: 'proposed, in notice', active: 'active', retired: 'retired', faulted: 'faulted' };

async function main() {
  const [n, w] = await Promise.all([notaries(), witnesses()]);
  const nb = $('[data-notaries]');
  if (!n?.items) nb.innerHTML = '<tr><td colspan="6" class="empty">The API is not answering right now.</td></tr>';
  else if (!n.items.length) nb.innerHTML = '<tr><td colspan="6" class="empty">No notary registered yet.</td></tr>';
  else nb.innerHTML = n.items.map(x => {
    const g = x.grade === 'B' ? '<span class="pill b" title="our server key, not sealed hardware">B</span>' : `<span class="pill a">${esc(x.grade)}</span>`;
    const st = x.status === 'faulted' ? '<span class="pill fault">faulted</span>' : esc(STATUS[x.status] || x.status);
    const m = x.measurement ? `${esc(x.measurement.platform || '')} ${esc(short(x.measurement.digest || '', 6, 4))}${x.measurement.build ? ` · build ${esc(x.measurement.build)}` : ''}` : 'none (server key)';
    return `<tr><td title="${esc(x.pubkey)}">${esc(short(x.pubkey, 6, 6))}</td><td>${g}</td><td>${st}</td><td class="wrap">${m}</td><td class="num">${group(x.next_seq)}</td><td class="num">${group(x.activate_after_slot ?? '')}</td></tr>`;
  }).join('');
  const wb = $('[data-witnesses]');
  if (!w?.items) wb.innerHTML = '<tr><td colspan="5" class="empty">The API is not answering right now.</td></tr>';
  else if (!w.items.length) wb.innerHTML = '<tr><td colspan="5" class="empty">No witness registered yet. Run one: the command is below.</td></tr>';
  else wb.innerHTML = w.items.map(x => {
    const key = x.pubkey || x.key || '';
    const cos = Array.isArray(x.cosigns) ? x.cosigns.length : x.cosigns;
    return `<tr><td title="${esc(key)}">${esc(short(key, 6, 6))}</td><td class="num">${comma(cos ?? 0)}</td><td class="num">${group(x.last_cosigned_seq ?? x.last_seq ?? '')}</td><td class="num">${sol(x.earned ?? x.earned_lamports ?? 0, 3)} SOL</td><td title="${esc(x.owner || '')}">${x.owner ? esc(short(x.owner, 4, 4)) : '<span class="mute">n/a</span>'}</td></tr>`;
  }).join('');
}
main();
