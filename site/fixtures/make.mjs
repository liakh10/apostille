#!/usr/bin/env node
// Development fixture for the site (never served by a deployed page: only serve.mjs --fixtures and site/test read it). Every receipt is internally consistent: real leaf hashes (ui/verify.js encoder), real Ed25519 promises
// from deterministic throwaway keys made here (not service keys, never stored elsewhere), real RFC 9162 roots and proofs,
// signed heads and salted commits for the published rows, all through @apostille/sdk (sdk/dist), so the receipt page's
// "verify in your browser" (the same SDK) runs for real against it.
//   node site/fixtures/make.mjs        → site/fixtures/fixture.json
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { encodeReceipt, leafOf, promiseMessage, headMessage, merkleRoot, inclusionPath, requestCommit, responseCommit, encodeFlags, toBase64 } from '../../sdk/dist/index.js';
import { toHex, b58 } from '../../ui/fmt.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const OUT = path.join(here, 'fixture.json');

// deterministic PRNG so the fixture is byte-stable
let seed = 0x5eed1234;
const rnd = () => { seed = (seed * 1664525 + 1013904223) >>> 0; return seed / 2 ** 32; };
const pick = a => a[Math.floor(rnd() * a.length)];
const int = (a, b) => a + Math.floor(rnd() * (b - a + 1));
const hex32 = label => toHex(crypto.createHash('sha256').update(`fixture:${label}`).digest());

function keyFrom(label) {
  const s = crypto.createHash('sha256').update(`apostille-fixture-key:${label}`).digest();
  const der = Buffer.concat([Buffer.from('302e020100300506032b657004220420', 'hex'), s]);
  const priv = crypto.createPrivateKey({ key: der, format: 'der', type: 'pkcs8' });
  const pub = crypto.createPublicKey(priv).export({ format: 'der', type: 'spki' }).subarray(-32);
  return { priv, pub: new Uint8Array(pub) };
}

const MODELS = [
  [1, 1, 'claude-sonnet-5', 'claude-sonnet-5-20261104', 30],
  [1, 1, 'claude-haiku-5-5', 'claude-haiku-5-5-20261015', 22],
  [1, 1, 'claude-opus-5-5', 'claude-opus-5-5-20261120', 9],
  [2, 2, 'gpt-5.2', 'gpt-5.2-2026-10-07', 14],
  [2, 3, 'gpt-5-mini', 'gpt-5-mini-2025-08-07', 9],
  [3, 4, 'gemini-3-pro', 'gemini-3-pro-preview-11-2026', 6],
  [3, 4, 'gemini-3-flash', 'gemini-3-flash-002', 5],
  [4, 5, 'grok-4.3', 'grok-4.3-1105', 3],
  [5, 6, 'deepseek/deepseek-v3.2', 'deepseek/deepseek-v3.2', 2],
  [5, 6, 'meta-llama/llama-4-maverick', 'meta-llama/llama-4-maverick-17b-128e', 1],
];
const weighted = () => { const t = MODELS.reduce((a, m) => a + m[4], 0); let x = rnd() * t; for (const m of MODELS) { x -= m[4]; if (x <= 0) return m; } return MODELS[0]; };
const ENDPOINTS = { 1: '/anthropic/v1/messages', 2: '/openai/v1/chat/completions', 3: '/openai/v1/responses', 4: '/google/v1beta/models:generateContent', 5: '/xai/v1/chat/completions', 6: '/openrouter/v1/chat/completions' };
const PUBLISHED = [
  ['Classify this support ticket as billing, bug or other: "The export button does nothing on Safari."', 'bug'],
  ['Return the JSON {"ok":true} and nothing else.', '{"ok":true}'],
  ['Translate to French: the receipt verifies offline.', 'Le recu se verifie hors ligne.'],
  ['Is 7919 prime? Answer yes or no.', 'yes'],
  ['Score this answer from 0 to 10 for correctness: "Water boils at 100 C at sea level."', '10'],
];

const notaryA = keyFrom('notary-a');
const notaryB = keyFrom('notary-b');
const witnesses = Array.from({ length: 6 }, (_, i) => keyFrom(`witness-${i}`));
const MEAS = { platform: 'TDX', digest: hex32('mrtd'), build: '0.1.0', source_commit: hex32('commit').slice(0, 40) };

const PROGRAM_ID = b58(crypto.createHash('sha256').update('apostille-fixture-program').digest());
// the cluster domain promises and heads are bound to (A2-09, canon v2): a fixed fixture value, never a real cluster
const DOMAIN = hex32('cluster-domain');
const sign = (key, msg) => toHex(crypto.sign(null, Buffer.from(msg), key.priv));
const SLOT0 = 476_470_000;
const receipts = [];
const batches = [];
let slot = SLOT0;

async function makeBatch(notary, grade, seq, size, cosigns, landed) {
  const items = [];
  const startSlot = slot;
  for (let i = 0; i < size; i++) {
    const [pid, eid, req, rep] = weighted();
    const after = startSlot + Math.floor((i / size) * 140);
    const usageIn = int(40, 9000), usageOut = int(1, 1800);
    const pubIdx = rnd() < .08 ? (seq + i) % PUBLISHED.length : -1;
    const flags = encodeFlags({ streamed: rnd() < .6, salted: true, published: pubIdx >= 0, grade, exempt: rnd() < .15 });
    const t0 = 1_780_000_000_000 + after * 400;
    let reveal = null;
    if (pubIdx >= 0) {
      const [q, a] = PUBLISHED[pubIdx];
      const salt = hex32(`salt:${seq}:${i}`);
      const prov = ['', 'anthropic', 'openai', 'google', 'xai', 'openrouter'][pid];
      reveal = {
        salt,
        request: { v: 1, provider: prov, endpoint: eid, model: req, headers: {}, body: { model: req, max_tokens: 256, messages: [{ role: 'user', content: q }] } },
        response: { v: 1, status: 200, body: { model: rep, content: [{ type: 'text', text: a }], usage: { input_tokens: usageIn, output_tokens: usageOut } } },
      };
    }
    const r = {
      version: 1, notary: b58(notary.pub), batch_seq: String(seq), leaf_index: i,
      provider_id: pid, endpoint_id: Math.min(eid, 4), model_requested: req, model_reported: rep,
      request_commit: reveal ? await requestCommit(reveal.salt, reveal.request) : hex32(`req:${seq}:${i}`),
      response_commit: reveal ? await responseCommit(reveal.salt, reveal.response) : hex32(`res:${seq}:${i}`),
      usage_in: usageIn, usage_out: usageOut,
      provider_request_id_hash: hex32(`rid:${seq}:${i}`), tls_spki_hash: hex32(`spki:${pid}`),
      after_blockhash: hex32(`bh:${after}`), after_slot: String(after),
      t_start_ms: String(t0), t_end_ms: String(t0 + int(300, 9000)),
      tab: b58(crypto.createHash('sha256').update(`tab:${int(1, 40)}`).digest()),
      flags,
    };
    const leaf = await leafOf(r);
    const issue = String(after + int(1, 12));   // the notary's slot when the leaf became final (AP-02), signed in the promise (AP-01)
    items.push({ r, leaf, issue, sig: sign(notary, promiseMessage(PROGRAM_ID, DOMAIN, b58(notary.pub), r.batch_seq, i, leaf, issue)), reveal, bytes: toBase64(encodeReceipt(r)) });
  }
  const leaves = items.map(x => x.leaf);
  const root = toHex(await merkleRoot(leaves));
  const firstAfter = items[0].r.after_slot, lastAfter = items.at(-1).r.after_slot;
  const headSig = sign(notary, headMessage(PROGRAM_ID, DOMAIN, b58(notary.pub), seq, size, root, firstAfter, lastAfter));
  const postSlot = startSlot + 150 + int(2, 30);
  slot = postSlot + int(0, 4);
  const cos = landed ? witnesses.slice(0, cosigns).map((w, k) => ({ witness: b58(w.pub), slot: String(postSlot + 20 + k * int(8, 60)) })) : [];
  const tx = b58(crypto.createHash('sha512').update(`tx:${seq}`).digest());
  const batch = landed ? { notary: b58(notary.pub), seq: String(seq), root, size, slot: String(postSlot), first_after_slot: firstAfter, last_after_slot: lastAfter, head_sig: headSig, cosigns: cos, quorum: 3, tx } : null;
  if (batch) batches.push(batch);
  for (let i = 0; i < items.length; i++) {
    const { r, leaf, sig, reveal, bytes, issue } = items[i];
    receipts.push({
      format: 'apostille-bundle-1', program_id: PROGRAM_ID, domain: DOMAIN,
      id: `${b58(notary.pub).slice(0, 4)}-${seq}-${i}`,
      grade, status: !batch ? 'promised' : cos.length >= 3 ? 'witnessed' : 'batched',
      provider: ['', 'anthropic', 'openai', 'google', 'xai', 'openrouter'][r.provider_id],
      endpoint: ENDPOINTS[r.endpoint_id],
      receipt: r, receipt_bytes: bytes, leaf: toHex(leaf), promise_sig: sig, issue_slot: issue,
      batch: batch ? { seq: batch.seq, root, slot: batch.slot, size, first_after_slot: firstAfter, last_after_slot: lastAfter, head_sig: headSig, cosigns: cos, quorum: 3, tx } : null,
      proof: batch ? { index: i, size, path: (await inclusionPath(i, leaves)).map(toHex) } : null,
      epoch: null,
      measurement: grade === 'A' ? MEAS : null,
      published: reveal,
    });
  }
}

// notary A (Grade A): five landed batches, the newest one still collecting cosigns, then an open (promised) batch
const plan = [[18199, 41, 6], [18200, 57, 5], [18201, 38, 7], [18202, 64, 5], [18203, 49, 4], [18204, 33, 2]];
for (const [seq, size, c] of plan) await makeBatch(notaryA, 'A', seq, size, c, true);
// notary B (Grade B, phase 0 style): two landed batches
await makeBatch(notaryB, 'B', 311, 22, 3, true);
await makeBatch(notaryB, 'B', 312, 17, 3, true);
await makeBatch(notaryA, 'A', 18205, 12, 0, false);

// newest first by after_slot
receipts.sort((a, b) => Number(b.receipt.after_slot) - Number(a.receipt.after_slot) || b.receipt.leaf_index - a.receipt.leaf_index);
batches.sort((a, b) => Number(b.slot) - Number(a.slot));

const census = {};
for (const x of receipts) {
  const k = `${x.provider}|${x.receipt.model_reported}`;
  const c = census[k] ||= { provider: x.provider, model_reported: x.receipt.model_reported, model_requested: new Set(), calls: 0, tokens_in: 0, tokens_out: 0 };
  c.calls++; c.tokens_in += x.receipt.usage_in; c.tokens_out += x.receipt.usage_out; c.model_requested.add(x.receipt.model_requested);
}
// scale the census to a full day (fixture only)
const rows = Object.values(census).map(c => ({ ...c, model_requested: [...c.model_requested], calls: c.calls * 211, tokens_in: c.tokens_in * 211, tokens_out: c.tokens_out * 211 })).sort((a, b) => b.calls - a.calls);

const fixture = {
  _note: 'development fixture: used only by serve.mjs --fixtures and the tests; never on a deployed site',
  program_id: PROGRAM_ID,
  domain: DOMAIN,
  slot: String(slot + 40),
  stats: {
    calls_paid: 1_204_577 - 188_412, calls_exempt: 188_412, tokens_in: 912_446_310, tokens_out: 203_118_957,
    batches: 18_204 + 312, witnesses_active: 6, fidelity_lamports: 41_270_000_000, verify_programs: 48, tabs_open: 312, faults: 0,
    slot: String(slot + 40), last_batch: batches[0] && { notary: batches[0].notary, seq: batches[0].seq, slot: batches[0].slot, size: batches[0].size, cosigns: batches[0].cosigns.length },
  },
  receipts,
  batches,
  // shapes as api/v1 INDEXER_SHAPE: witnesses [{ pubkey, owner, earned, last_cosigned_seq, cosigns }]
  witnesses: witnesses.map((w, i) => ({ pubkey: b58(w.pub), owner: b58(keyFrom(`owner-${i}`).pub), earned: int(20, 400) * 10_000_000, last_cosigned_seq: String(18204 - (i > 3 ? 1 : 0)), cosigns: int(900, 18000) })),
  notaries: [
    { pubkey: b58(notaryA.pub), grade: 'A', status: 'active', measurement: MEAS, next_seq: '18206', activate_after_slot: String(SLOT0 - 2_000_000) },
    { pubkey: b58(notaryB.pub), grade: 'B', status: 'active', measurement: null, next_seq: '313', activate_after_slot: String(SLOT0 - 2_400_000) },
  ],
  census: { window: 'day', rows },
  status: {
    slot: String(slot + 40),
    components: [
      { id: 'log', ok: true, detail: '8 closed batches in the log store' },
      { id: 'indexer', ok: true, detail: `at slot ${slot + 40}` },
      { id: 'notaries', ok: true, detail: '2 active' },
      { id: 'witnesses', ok: true, detail: '6 registered' },
    ],
  },
};
fs.writeFileSync(OUT, JSON.stringify(fixture));
console.log(`fixture: ${receipts.length} receipts, ${batches.length} batches → ${path.relative(process.cwd(), OUT)} (${(fs.statSync(OUT).size / 1024).toFixed(0)} KB)`);
