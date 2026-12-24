// /r/:id: the stamp for one receipt, every check run in the browser with the Apostille SDK, the full record, the published
// content (opt-in), a reveal form for the caller's salt, and share actions (link, X, card image, bundle JSON).
import { verifyBundle, requestCommit, responseCommit, parseStrictJson, toBase64 } from '/sdk/dist/index.js';
import { receipt, notaries } from './data.js';
import { normalize, stampSVG } from './stamp.js';
import { SPECIMEN } from './specimen.js';
import { esc, group, comma, hashGroups } from './fmt.js';
import { copy } from './app.js';

const cfg = window.APOSTILLE || {};
const DOMAIN = cfg.DOMAIN || location.host;
const ORIGIN = cfg.DOMAIN ? `https://${cfg.DOMAIN}` : location.origin;
const id = decodeURIComponent((location.pathname.match(/^\/r\/([^/?#]+)/) || [])[1] || new URLSearchParams(location.search).get('id') || '');
const $ = s => document.querySelector(s);
const ICON = {
  true: '<svg class="mk" viewBox="0 0 24 24" aria-label="passed"><rect x="2" y="2" width="20" height="20" rx="2" fill="none" stroke="currentColor" stroke-width="2"/><path d="M6.5 12.5l3.6 3.6 7.4-8" fill="none" stroke="currentColor" stroke-width="2.4"/></svg>',
  false: '<svg class="mk" viewBox="0 0 24 24" aria-label="failed"><rect x="2" y="2" width="20" height="20" rx="2" fill="none" stroke="currentColor" stroke-width="2"/><path d="M7.5 7.5l9 9m0-9l-9 9" stroke="currentColor" stroke-width="2.4"/></svg>',
  null: '<svg class="mk" viewBox="0 0 24 24" aria-label="pending"><rect x="2" y="2" width="20" height="20" rx="2" fill="none" stroke="currentColor" stroke-width="2" stroke-dasharray="3 3"/></svg>',
};

// SDK check names → plain labels
const LABEL = {
  'receipt encodes': 'The receipt decodes (APOSTILLE-1)',
  'receipt bytes match fields': 'Its bytes match its fields',
  'leaf hash': 'Leaf recomputed from the receipt',
  'promise signature': 'Promise signed by the notary key (Ed25519)',
  'post-quantum signature': 'Same promise signed with hashes (SLH-DSA), checked by our server: browsers have no SLH-DSA',
  'issued after the call started': 'Promise issued after the call started',
  'program id': 'Bound to the Post-Quantum Apostille program',
  'bundle is for the expected program': 'For this deployment of the program',
  "proof is for this receipt's place": 'The proof is for this batch and leaf',
  'inclusion in batch root': 'Leaf included in the batch root',
  "notary's signed head": 'Batch head signed by the notary',
  'receipt slot inside the batch window': 'Receipt slot inside the batch window',
  'batch root authenticated': 'Batch root authenticated',
  'batch in epoch root': 'Batch folded into its epoch',
  'request matches request_commit': 'Published request matches its commit',
  'response matches response_commit': 'Published response matches its commit',
  'claimed grade within the notary\'s registered grade': 'Claimed grade within the registered grade',
};

let bundle = null;
let registered = null;

function drawStamp(v, specimen = false) {
  const s = normalize({ ...v, registered_grade: registered || v.registered_grade || undefined });
  $('[data-stamp] .wide').innerHTML = stampSVG(s, { layout: 'wide', uid: 'rw', host: DOMAIN, specimen });
  $('[data-stamp] .tall').innerHTML = stampSVG(s, { layout: 'tall', uid: 'rt', host: DOMAIN, specimen });
  return s;
}

async function runChecks() {
  const list = $('[data-checks]');
  list.innerHTML = '<li data-ok="null">' + ICON.null + '<span class="lbl">Checking</span></li>';
  // audit AP-01: promises and heads bind one deployment; pin the program id from config once it is set
  const opts = {};
  if (registered) opts.registeredGrade = registered;
  if (cfg.PROGRAM) opts.programId = cfg.PROGRAM;
  // the second signature: the key is the one published in config.js, never one the receipt brings
  opts.pqKey = cfg.PQ_KEY || undefined;
  opts.pqVerify = async (key, message, signature) => {
    const r = await fetch(`${cfg.API || ''}/v1/pq/verify`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ key: toBase64(key), message: toBase64(message), signature: toBase64(signature) }) });
    const j = await r.json();
    if (j.ok === null || j.ok === undefined) throw Error(j.detail || j.error?.message || 'the check did not run');
    return j.ok === true;
  };
  const res = await verifyBundle(bundle, opts);
  const rows = res.checks.map(c => ({ ok: c.ok, label: LABEL[c.name] || c.name, detail: c.name === 'leaf hash' ? hashGroups(c.detail) : c.detail || '' }));
  // chain-side facts the API reports (the indexer reads the program's events)
  const b = bundle.batch;
  if (!b) rows.push({ ok: null, label: 'Batch posted on Solana', detail: 'the batch has not landed yet; the promise above binds its place' });
  else {
    rows.push({ ok: b.slot ? true : null, label: 'Batch posted on Solana', detail: b.slot ? `post_batch at slot ${group(b.slot)}${b.tx ? ` · tx ${b.tx.slice(0, 10)}…` : ''}` : 'not on chain yet' });
    const n = Array.isArray(b.cosigns) ? b.cosigns.length : Number(b.cosigns) || 0;
    const q = Number(b.quorum) || 3;
    rows.push({ ok: n >= q ? true : null, label: 'Batch co-signed by witnesses', detail: `${n} cosign${n === 1 ? '' : 's'}, quorum ${q}` });
  }
  const grade = registered || 'unverified';
  rows.push({
    ok: grade === 'A' || grade === 'A+' ? true : null,
    label: grade === 'B' ? 'Grade B: signed by our server key, not sealed hardware' : grade === 'unverified' ? 'Grade not verified: the notary is not in the registry the API returned' : `Grade ${grade}: the key lives in measured hardware`,
    detail: `claimed in the receipt: ${res.claimed_grade}${registered ? `, registered: ${registered}` : ''}`,
  });
  if (bundle.status === 'faulted' || bundle.fault) rows.push({ ok: false, label: 'The notary was proven faulty', detail: bundle.fault?.slot ? `fault at slot ${group(bundle.fault.slot)}` : '' });
  list.innerHTML = rows.map(r => `<li data-ok="${r.ok}">${ICON[r.ok]}<span class="lbl">${esc(r.label)}</span>${r.detail ? `<span class="det">${esc(r.detail)}</span>` : ''}</li>`).join('');
  const level = { promised: 'promised, its batch not yet proven', included: 'included in a batch', epoch: 'folded into an epoch', invalid: 'does not verify' }[res.level];
  return { res, level };
}

function record(v, s) {
  const r = v.receipt;
  const b = v.batch;
  const rows = [
    ['Provider', `${s.provider} · ${s.host}${v.endpoint ? ` · ${v.endpoint}` : ''}`],
    ['Model requested', r.model_requested],
    ['Model reported', r.model_reported],
    ['Tokens', `${comma(r.usage_in)} in · ${comma(r.usage_out)} out${s.flags.streamed ? ' · streamed' : ''}`],
    ['Request commit', hashGroups(r.request_commit)],
    ['Response commit', hashGroups(r.response_commit)],
    ['Provider request id (sha-256)', hashGroups(r.provider_request_id_hash)],
    ['Provider TLS key (sha-256)', hashGroups(r.tls_spki_hash)],
    ['After blockhash', `${hashGroups(r.after_blockhash)} · slot ${group(r.after_slot)}`],
    ['Upstream time', `${comma(Number(r.t_end_ms) - Number(r.t_start_ms))} ms (enclave clock, informational)`],
    ['Notary', r.notary],
    ['Tab', /^1{32}$/.test(r.tab) ? 'none (x402 or anonymous)' : r.tab],
    ['Batch and leaf', `${group(r.batch_seq)} · leaf ${group(r.leaf_index)}${b ? ` of ${group(b.size)}` : ' (promised)'}`],
    ...(b ? [['Batch root', hashGroups(b.root)], ['Batch slot', `${group(b.slot)}${b.tx ? ` · ${b.tx}` : ''}`],
      ['Witnesses', (b.cosigns || []).map(c => `${c.witness} (slot ${group(c.slot)})`).join('\n') || 'none yet']] : []),
    ['Leaf', hashGroups(v.leaf)],
    ['Promise signature (Ed25519)', v.promise_sig],
    ['Post-quantum signature (SLH-DSA-SHA2-128s, base64)', v.pq_sig ? `${v.pq_sig.slice(0, 96)}… (7,856 bytes, whole in the bundle JSON)` : 'missing'],
  ];
  $('[data-ftable]').innerHTML = rows.map(([k, val]) => `<tr><th scope="row">${esc(k)}</th><td>${esc(val).replace(/\n/g, '<br>')}</td></tr>`).join('');
  const p = v.published;
  if (p) {
    const q = textOf(p.request, 'request'), a = textOf(p.response, 'response');
    $('[data-published]').innerHTML = `<div class="published"><span class="k">Published by the caller: request</span><p>${esc(q)}</p><span class="k">Response</span><p>${esc(a)}</p></div>`;
  }
  $('[data-record]').hidden = false;
  $('[data-reveal]').hidden = !!p;
}

/** a readable line from a canonical object (Anthropic / OpenAI shapes); the JSON itself when the shape is unknown */
function textOf(c, kind) {
  const body = c?.body ?? c;
  try {
    if (kind === 'request') {
      const m = body.messages || body.input;
      if (Array.isArray(m)) { const last = m.at(-1); return typeof last.content === 'string' ? last.content : last.content.map(x => x.text || '').join(''); }
      if (body.contents) return body.contents.at(-1).parts.map(x => x.text || '').join('');
    } else {
      if (Array.isArray(body.content)) return body.content.map(x => x.text || '').join('');
      if (body.choices) return body.choices[0].message.content;
      if (body.output_text) return body.output_text;
      if (body.candidates) return body.candidates[0].content.parts.map(x => x.text || '').join('');
    }
  } catch { /* fall through */ }
  return JSON.stringify(c);
}

function share(s) {
  const url = `${ORIGIN}/r/${encodeURIComponent(s.id)}`;
  $('[data-share]').hidden = false;
  $('[data-share-copy]').onclick = e => copy(url, e.currentTarget);
  $('[data-share-json]').onclick = e => copy(JSON.stringify(bundle, null, 2), e.currentTarget);
  const text = `Sealed AI call: ${s.provider} ${s.modelReported}, batch ${s.seq}. Verify it yourself:`;
  $('[data-share-x]').href = `https://x.com/intent/post?text=${encodeURIComponent(text)}&url=${encodeURIComponent(url)}`;
  $('[data-share-card]').href = `/api/card?id=${encodeURIComponent(s.id)}`;
  $('[data-share-card]').setAttribute('download', `apostille-${s.id}.png`);
}

$('[data-reveal-form]').addEventListener('submit', async e => {
  e.preventDefault();
  const f = new FormData(e.currentTarget);
  const out = $('[data-reveal-out]');
  try {
    const salt = String(f.get('salt')).trim().toLowerCase();
    const parts = [];
    if (String(f.get('request')).trim()) parts.push((await requestCommit(salt, parseStrictJson(String(f.get('request'))))) === bundle.receipt.request_commit ? 'request matches' : 'request does NOT match');
    if (String(f.get('response')).trim()) parts.push((await responseCommit(salt, parseStrictJson(String(f.get('response'))))) === bundle.receipt.response_commit ? 'response matches' : 'response does NOT match');
    out.textContent = parts.join(' · ') || 'paste a request or a response';
  } catch (err) {
    out.textContent = `cannot check: ${err.message}`;
  }
});

async function main() {
  $('[data-rid]').textContent = id || 'no id';
  if (!id) { $('[data-rstate]').textContent = 'This link has no receipt id.'; return; }
  if (id === 'specimen') {
    // the sample stamp from the home page: drawn from built-in values, no API call, nothing to verify
    drawStamp(SPECIMEN, true);
    $('[data-rerun]').hidden = true;   // nothing to run again on sample values
    $('[data-rstate]').textContent = 'Specimen: sample values, not a real call. Every real receipt has a page like this one, with its checks.';
    $('[data-checks]').innerHTML = `<li data-ok="null">${ICON.null}<span class="lbl">Nothing to verify on a specimen</span><span class="det">a real receipt runs every check here: leaf, promise, inclusion, signed head, batch on chain, witnesses, grade</span></li>`;
    return;
  }
  const [v, ns] = await Promise.all([receipt(id), notaries()]);
  if (!v || v.__missing) {
    $('[data-rstate]').textContent = v?.__missing ? 'No receipt with this id in the log. Receipts appear here as soon as the gateway issues them.' : 'The API is not answering right now. The receipt is safe in the log; try again shortly.';
    $('[data-checks]').innerHTML = `<li data-ok="null">${ICON.null}<span class="lbl">Nothing to check yet</span></li>`;
    return;
  }
  bundle = v;
  const notary = (ns?.items || []).find(n => n.pubkey === v.receipt?.notary);
  registered = notary?.grade || null;
  const s = drawStamp(v);
  record(v, s);
  share(s);
  const { level } = await runChecks();
  $('[data-rstate]').textContent = `${s.provider} · ${s.modelReported} · ${level}${registered === 'B' ? ' · Grade B' : ''}`;
  $('[data-rerun]').disabled = false;
  $('[data-rerun]').onclick = runChecks;
}

main();
