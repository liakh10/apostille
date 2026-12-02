#!/usr/bin/env node
// Development fixture for the site (never served on a deployed site: data.js uses it only with ?fixture, serve.mjs only
// with --fixtures). Every receipt is internally consistent: real leaf hashes (ui/verify.js encoder), real Ed25519 promises
// from deterministic throwaway keys made here (not service keys, never stored elsewhere), real RFC 6962 roots and proofs,
// so the receipt page's "verify in your browser" runs for real against it.
//   node site/fixtures/make.mjs        → ui/fixture.json
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { leafHash, promiseMessage, mth, auditPath, sha256 } from '../../ui/verify.js';
import { toHex, b58 } from '../../ui/fmt.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const OUT = path.join(here, '../../ui/fixture.json');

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
    const flags = (rnd() < .6 ? 1 : 0) | 2 | (rnd() < .08 ? 4 : 0) | ((grade === 'A' ? 1 : 0) << 3);
    const t0 = 1_780_000_000_000 + after * 400;
    const r = {
      version: 1, notary: toHex(notary.pub), batch_seq: String(seq), leaf_index: i,
      provider_id: pid, endpoint_id: eid, model_requested: req, model_reported: rep,
      request_commit: hex32(`req:${seq}:${i}`), response_commit: hex32(`res:${seq}:${i}`),
      usage_in: usageIn, usage_out: usageOut,
      provider_request_id_hash: hex32(`rid:${seq}:${i}`), tls_spki_hash: hex32(`spki:${pid}`),
      after_blockhash: hex32(`bh:${after}`), after_slot: String(after),
      t_start_ms: String(t0), t_end_ms: String(t0 + int(300, 9000)),
      tab: rnd() < .9 ? hex32(`tab:${int(1, 40)}`) : '0'.repeat(64),
      flags,
    };
    const leaf = await leafHash(r);
    const sig = crypto.sign(null, Buffer.from(promiseMessage(r.batch_seq, i, leaf)), notary.priv);
    items.push({ r, leaf, sig: toHex(sig) });
  }
  const leaves = items.map(x => x.leaf);
  const root = toHex(await mth(leaves));
  const postSlot = startSlot + 150 + int(2, 30);
  slot = postSlot + int(0, 4);
  const cos = landed ? witnesses.slice(0, cosigns).map((w, k) => ({ witness: b58(w.pub), slot: String(postSlot + 20 + k * int(8, 60)) })) : [];
  const batch = landed ? { notary: b58(notary.pub), seq: String(seq), root, size, slot: String(postSlot), first_after_slot: items[0].r.after_slot, last_after_slot: items.at(-1).r.after_slot, cosigns: cos, quorum: 3, tx: b58(await sha256(new TextEncoder().encode(`tx:${seq}`))).slice(0, 44) + b58(await sha256(new TextEncoder().encode(`tx2:${seq}`))).slice(0, 43) } : null;
  if (batch) batches.push(batch);
  for (let i = 0; i < items.length; i++) {
    const { r, leaf, sig } = items[i];
    const f = r.flags;
    const pub = (f & 4) ? PUBLISHED[(seq + i) % PUBLISHED.length] : null;
    receipts.push({
      id: `${b58(notary.pub).slice(0, 4)}-${seq}-${i}`,
      grade, status: !batch ? 'promised' : cos.length >= 3 ? 'witnessed' : 'batched',
      provider: ['', 'anthropic', 'openai', 'google', 'xai', 'openrouter'][r.provider_id],
      endpoint: ENDPOINTS[r.endpoint_id],
      receipt: r, leaf: toHex(leaf), promise_sig: sig,
      batch: batch ? { seq: batch.seq, root, slot: batch.slot, size, cosigns: cos, quorum: 3, tx: batch.tx } : null,
      proof: batch ? { index: i, size, path: (await auditPath(i, leaves)).map(toHex) } : null,
      measurement: grade === 'A' ? MEAS : null,
      published: pub ? { request: pub[0], response: pub[1] } : null,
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
  _note: 'development fixture: used only with ?fixture or serve.mjs --fixtures; never on a deployed site',
  slot: String(slot + 40),
  stats: {
    calls_paid: 1_204_577 - 188_412, calls_exempt: 188_412, tokens_in: 912_446_310, tokens_out: 203_118_957,
    batches: 18_204 + 312, witnesses_active: 6, fidelity_lamports: '41270000000', verify_programs: 48, tabs_open: 312, faults: 0,
    slot: String(slot + 40), last_batch: batches[0] && { notary: batches[0].notary, seq: batches[0].seq, slot: batches[0].slot, size: batches[0].size, cosigns: batches[0].cosigns.length },
  },
  receipts,
  batches,
  witnesses: witnesses.map((w, i) => ({ key: b58(w.pub), earned_lamports: String(int(20, 400) * 10_000_000), cosigns: int(900, 18000), last_seq: String(18204 - (i > 3 ? 1 : 0)), vouches: i < 4 ? [b58(notaryA.pub)] : [], since_slot: String(SLOT0 - int(1, 9) * 216000) })),
  notaries: [
    { pubkey: b58(notaryA.pub), grade: 'A', status: 'active', measurement: MEAS, next_seq: '18206', vouches: 4, activated_slot: String(SLOT0 - 2_000_000) },
    { pubkey: b58(notaryB.pub), grade: 'B', status: 'active', measurement: null, next_seq: '313', vouches: 0, activated_slot: String(SLOT0 - 2_400_000) },
  ],
  census: { window: 'day', rows },
  status: {
    slot: String(slot + 40),
    components: [
      { id: 'gateway', label: 'Gateway (notary A)', ok: true, detail: 'Grade A, TDX, build 0.1.0' },
      { id: 'gateway-b', label: 'Gateway (notary B)', ok: true, detail: 'Grade B, server key' },
      { id: 'batcher', label: 'Batch posting', ok: true, detail: 'last batch 18 204, 4 slots behind the window' },
      { id: 'witnesses', label: 'Witness quorum', ok: true, detail: '6 active, quorum met on the last 5 batches' },
      { id: 'log', label: 'Log store', ok: true, detail: 'every landed batch fetchable' },
      { id: 'rpc', label: 'Blockhash sources', ok: true, detail: '2 sources agree within 1 slot' },
      { id: 'indexer', label: 'Indexer', ok: true, detail: '2 slots behind the tip' },
    ],
  },
};
fs.writeFileSync(OUT, JSON.stringify(fixture));
console.log(`fixture: ${receipts.length} receipts, ${batches.length} batches → ${path.relative(process.cwd(), OUT)} (${(fs.statSync(OUT).size / 1024).toFixed(0)} KB)`);
