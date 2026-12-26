#!/usr/bin/env node
// LIVE run (spends real money, a few tenths of a cent): the gateway as a child process (Grade B lab, real mainnet blockhashes from two
// RPCs, read-only), then real Claude Haiku 5.5 calls through it from: raw HTTP (buffered + streamed), the Anthropic SDK, the OpenAI SDK
// on Anthropic's OpenAI-compatible endpoint, the Vercel AI SDK (Anthropic provider + OpenAI-compatible provider) and Claude Code
// (ANTHROPIC_BASE_URL + ANTHROPIC_CUSTOM_HEADERS). Every receipt is verified; then the child writes a heap snapshot and the provider key
// is searched for in the snapshot, the child's logs and the whole data dir (count only, the key is never printed).
// Budget: the gateway's lab guard (APOSTILLE_BUDGET_USD, ledger _x/flagship3/MODEL_LEDGER.tsv, allow-list claude-haiku-5-5 only).
// Usage: node test/live/live.mjs --paid [--no-claude-code] [--latency N]
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { spawn, execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';
import { checkView } from '../lib/harness.mjs';
import * as canon from '../../src/canon.mjs';
import { SseParser } from '../../src/sse.mjs';
import { resolve as resolveRoute } from '../../src/providers.mjs';
import { labBudget } from '../../src/budget.mjs';
import { FLAG } from '../../src/receipt.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const GW_DIR = path.resolve(here, '../..');
const REPO = path.resolve(GW_DIR, '..');
const req = createRequire(path.join(GW_DIR, 'test/recipes/package.json'));
const args = process.argv.slice(2);
const MODEL = 'claude-haiku-5-5';
const PORT = Number(process.env.APOSTILLE_LIVE_PORT || 5891);
const GW = `http://127.0.0.1:${PORT}`;
const LEDGER = path.resolve(REPO, '../_x/flagship3/MODEL_LEDGER.tsv');
const PROGRAM_ID = JSON.parse(fs.readFileSync(path.join(REPO, 'program/test/vectors.json'), 'utf8')).program_id;
const RPCS = process.env.APOSTILLE_LIVE_RPCS || 'https://api.mainnet-beta.solana.com,https://solana-rpc.publicnode.com';

if (!process.argv.includes('--paid')) { console.log('This test reads key files and makes paid model calls: run it with --paid. Nothing was read or called'); process.exit(0); }
console.log('PAID RUN: at most $' + (process.env.APOSTILLE_BUDGET_USD || '2') + ' a day, the lab budget guard refuses a call that could pass it');
const keyFile = path.join(os.homedir(), '.config/anthropic/api_key');
const KEY = (process.env.ANTHROPIC_API_KEY || fs.readFileSync(keyFile, 'utf8')).trim();
if (!KEY) throw Error('no Anthropic key');

const S = path.resolve(REPO, '../scratchpad/apostille-gateway', 'live-' + new Date().toISOString().replace(/[:.]/g, '-'));
fs.mkdirSync(S, { recursive: true });
const report = { at: new Date().toISOString(), model: MODEL, calls: [], checks: {} };
const ok = (name, cond, detail) => { report.checks[name] = cond ? 'ok' : `FAIL ${detail || ''}`; console.log(`${cond ? 'ok  ' : 'FAIL'} ${name}${detail && !cond ? ' ' + detail : ''}`); if (!cond) process.exitCode = 1; };

// 1. the gateway, as a separate process whose heap we can inspect
const out = fs.openSync(path.join(S, 'gateway.out'), 'w');
const child = spawn(process.execPath, ['--heapsnapshot-signal=SIGUSR2', path.join(GW_DIR, 'bin/gateway.mjs')], {
  cwd: S, stdio: ['ignore', out, out],
  env: {
    PATH: process.env.PATH, HOME: process.env.HOME, APOSTILLE_LAB: '1', APOSTILLE_PQ_KEY: await (await import('../lib/pq.mjs')).testPqPem(), APOSTILLE_OPEN: '1', APOSTILLE_GRADE: 'B', APOSTILLE_PORT: String(PORT),
    APOSTILLE_PROGRAM_ID: PROGRAM_ID, APOSTILLE_DATA: path.join(S, 'data'), APOSTILLE_RPCS: RPCS, APOSTILLE_MIN_RPCS: '2',
    APOSTILLE_BATCH_SLOTS: '25', APOSTILLE_BUDGET_USD: process.env.APOSTILLE_BUDGET_USD || '2', APOSTILLE_LEDGER: LEDGER,
    APOSTILLE_BUDGET_AGENT: 'gateway', APOSTILLE_BUDGET_PURPOSE: 'apostille gateway live e2e',
  },
});
const stop = () => { try { child.kill('SIGTERM'); } catch { /* gone */ } };
process.on('exit', stop);
for (let i = 0; ; i++) {
  try { const h = await (await fetch(GW + '/healthz')).json(); if (h.clock.slot) { report.notary = h.notary; break; } } catch { /* starting */ }
  if (i > 100) throw Error('gateway did not start: see ' + path.join(S, 'gateway.out'));
  await new Promise(r => setTimeout(r, 200));
}
console.log(`gateway up: notary ${report.notary}, data ${S}`);

async function receipt(id) {
  for (let i = 0; i < 50; i++) {
    const r = await fetch(GW + '/r/' + id);
    if (r.status === 200) return r.json();
    await new Promise(x => setTimeout(x, 100));
  }
  throw Error('no receipt ' + id);
}
async function record(label, id, extra = {}) {
  const v = await receipt(id);
  const rc = checkView(v, PROGRAM_ID);
  const row = { label, id, seq: v.seq, index: v.index, model_requested: rc.model_requested, model_reported: rc.model_reported, usage_in: rc.usage_in, usage_out: rc.usage_out, streamed: !!(rc.flags & FLAG.streamed), upstream_error: !!(rc.flags & FLAG.upstreamError), ...extra };
  report.calls.push(row);
  ok(`${label}: receipt verifies (leaf, promise, notary)`, true);
  ok(`${label}: model reported`, rc.model_reported.startsWith('claude-haiku-5-5'), rc.model_reported);
  ok(`${label}: no upstream error`, !row.upstream_error);
  return { v, rc };
}

const body = (extra = {}) => ({ model: MODEL, max_tokens: 64, output_config: { effort: 'low' }, messages: [{ role: 'user', content: 'Reply with exactly the word: sealed' }], ...extra });
const ahead = { 'content-type': 'application/json', 'x-api-key': KEY, 'anthropic-version': '2023-06-01' };

// 2. raw HTTP, buffered and streamed: recompute both commits from what came over the wire
for (const stream of [false, true]) {
  const b = body(stream ? { stream: true } : {});
  const raw = Buffer.from(JSON.stringify(b));
  const t0 = performance.now();
  const r = await fetch(GW + '/v1/messages', { method: 'POST', headers: ahead, body: raw });
  const bytes = Buffer.from(await r.arrayBuffer());
  const label = `raw HTTP ${stream ? 'streamed' : 'buffered'}`;
  ok(`${label}: HTTP 200`, r.status === 200, String(r.status));
  const { rc, v } = await record(label, r.headers.get('apostille-id'), { ms: Math.round(performance.now() - t0) });
  const salt = Buffer.from(r.headers.get('apostille-salt'), 'hex');
  const env = canon.requestEnvelope({ provider: 'anthropic', endpoint: 'anthropic.messages', model: MODEL, headers: { 'anthropic-version': '2023-06-01' }, query: '', body: b });
  ok(`${label}: request commit recomputed`, canon.requestCommit(salt, env).equals(rc.request_commit));
  let renv;
  if (stream) { const a = canon.assembler('anthropic.messages'); const p = new SseParser(e => a.event(e)); p.push(bytes); p.end(); renv = canon.responseEnvelopeStream(200, a.finish()); }
  else renv = canon.responseEnvelopeBuffered(200, bytes);
  ok(`${label}: response commit recomputed from the received bytes`, canon.responseCommit(salt, renv).equals(rc.response_commit));
  if (!stream) ok(`${label}: Apostille-Leaf header = receipt leaf`, r.headers.get('apostille-leaf') === v.leaf);
  // a live vector for the SDK (no credential inside: the request envelope keeps only semantic headers)
  fs.mkdirSync(path.join(GW_DIR, 'test/vectors'), { recursive: true });
  fs.writeFileSync(path.join(GW_DIR, `test/vectors/live-anthropic-${stream ? 'stream' : 'buffered'}.json`), JSON.stringify({
    about: 'A real Claude Haiku 5.5 exchange through the gateway (Grade B lab). Recompute request_commit and response_commit from these.',
    route: '/v1/messages', salt: salt.toString('hex'), request_envelope: env, response_bytes_b64: bytes.toString('base64'),
    response_envelope: renv, request_commit: rc.request_commit.toString('hex'), response_commit: rc.response_commit.toString('hex'),
    receipt_hex: v.receipt_hex, leaf: v.leaf, notary: v.notary, program_id: PROGRAM_ID,
  }, null, 1) + '\n');
}

// 3. Anthropic SDK (TypeScript): baseURL only
{
  const { default: Anthropic } = await import(req.resolve('@anthropic-ai/sdk'));
  const client = new Anthropic({ apiKey: KEY, baseURL: GW });
  const { data, response } = await client.messages.create(body()).withResponse();
  ok('Anthropic SDK create: text back', data.content.some(c => c.type === 'text'));
  await record('Anthropic SDK create', response.headers.get('apostille-id'));
  const stream = client.messages.stream(body());
  const final = await stream.finalMessage();
  const { response: sr } = await stream.withResponse();
  ok('Anthropic SDK stream: finalMessage', final.stop_reason !== null);
  await record('Anthropic SDK stream', sr.headers.get('apostille-id'));
}

// 4. OpenAI SDK against Anthropic's OpenAI-compatible endpoint through the gateway
{
  const { default: OpenAI } = await import(req.resolve('openai'));
  const client = new OpenAI({ apiKey: KEY, baseURL: GW + '/anthropic/v1' });
  const { data, response } = await client.chat.completions.create({ model: MODEL, max_tokens: 64, messages: [{ role: 'user', content: 'Reply with exactly the word: sealed' }] }).withResponse();
  ok('OpenAI SDK chat: text back', typeof data.choices?.[0]?.message?.content === 'string');
  await record('OpenAI SDK chat (Anthropic compat)', response.headers.get('apostille-id'));
  const { data: s, response: sresp } = await client.chat.completions.create({ model: MODEL, max_tokens: 64, stream: true, messages: [{ role: 'user', content: 'Reply with exactly the word: sealed' }] }).withResponse();
  let text = '';
  for await (const ch of s) text += ch.choices?.[0]?.delta?.content || '';
  ok('OpenAI SDK chat stream: text back', text.length > 0);
  await record('OpenAI SDK chat stream (Anthropic compat)', sresp.headers.get('apostille-id'));
}

// 5. Vercel AI SDK: Anthropic provider and the OpenAI-compatible provider
{
  const { generateText, streamText } = await import(req.resolve('ai'));
  const { createAnthropic } = await import(req.resolve('@ai-sdk/anthropic'));
  const { createOpenAICompatible } = await import(req.resolve('@ai-sdk/openai-compatible'));
  const anthropic = createAnthropic({ apiKey: KEY, baseURL: GW + '/anthropic/v1' });
  const g = await generateText({ model: anthropic(MODEL), prompt: 'Reply with exactly the word: sealed', maxOutputTokens: 64 });
  ok('Vercel AI SDK generateText: text back', g.text.length > 0);
  await record('Vercel AI SDK generateText (anthropic)', g.response.headers['apostille-id']);
  const st = streamText({ model: anthropic(MODEL), prompt: 'Reply with exactly the word: sealed', maxOutputTokens: 64 });
  let t = '';
  for await (const p of st.textStream) t += p;
  const resp = await st.response;
  ok('Vercel AI SDK streamText: text back', t.length > 0);
  await record('Vercel AI SDK streamText (anthropic)', resp.headers['apostille-id']);
  const compat = createOpenAICompatible({ name: 'apostille', apiKey: KEY, baseURL: GW + '/anthropic/v1' });
  const c = await generateText({ model: compat(MODEL), prompt: 'Reply with exactly the word: sealed', maxOutputTokens: 64 });
  ok('Vercel AI SDK openai-compatible: text back', c.text.length > 0);
  await record('Vercel AI SDK generateText (openai-compatible)', c.response.headers['apostille-id']);
}

// 6. Claude Code: one env var for the base URL, custom headers for Apostille (here a fixed salt, to prove the headers arrive)
if (!args.includes('--no-claude-code')) {
  const salt = crypto.randomBytes(32).toString('hex');
  const cfg = fs.mkdtempSync(path.join(S, 'claude-config-'));
  const before = new Set(report.calls.map(c => c.id));
  const outText = execFileSync('claude', ['-p', 'Reply with exactly the word: sealed', '--model', MODEL, '--max-turns', '1', '--tools', ''], {
    cwd: S, encoding: 'utf8', timeout: 180_000,
    env: {
      PATH: process.env.PATH, HOME: process.env.HOME, CLAUDE_CONFIG_DIR: cfg, ANTHROPIC_BASE_URL: GW, ANTHROPIC_API_KEY: KEY,
      ANTHROPIC_CUSTOM_HEADERS: `Apostille-Salt: ${salt}\nApostille-Publish: 1`, ANTHROPIC_SMALL_FAST_MODEL: MODEL, ANTHROPIC_DEFAULT_HAIKU_MODEL: MODEL,
      ANTHROPIC_DEFAULT_SONNET_MODEL: MODEL, ANTHROPIC_DEFAULT_OPUS_MODEL: MODEL, CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: '1', DISABLE_AUTOUPDATER: '1',
    },
  });
  ok('Claude Code: answered', /sealed/i.test(outText), outText.slice(0, 80));
  // the Claude Code calls are the sealed ones made in this window: find them in the access log by salt
  const dir = path.join(S, 'data', report.notary);
  const ids = [];
  for (const seq of fs.readdirSync(dir).filter(n => /^\d+$/.test(n))) {
    const idb = fs.readFileSync(path.join(dir, seq, 'ids.bin'));
    for (let i = 0; i < idb.length; i += 16) ids.push((await import('../../src/b58.mjs')).b58encode(idb.subarray(i, i + 16)));
  }
  let cc = 0;
  for (const id of ids.filter(x => !before.has(x))) {
    const v = await receipt(id);
    const rc = checkView(v, PROGRAM_ID);
    // the caller's salt was used: its commit differs from any other salt; check through the published-free path: re-sign check above,
    // and the gateway echoed the salt (seen in the access log as the request's Apostille-Salt)
    const pub = fs.readFileSync(path.join(dir, v.seq, 'published.jsonl'), 'utf8').split('\n').filter(Boolean).map(JSON.parse).find(x => x.index === v.index);
    ok('Claude Code: ANTHROPIC_CUSTOM_HEADERS reached the gateway (caller salt used, publish flag set)', pub?.salt === salt && !!(rc.flags & FLAG.published));
    if (pub) ok('Claude Code: published request + response recompute both commits', canon.requestCommit(Buffer.from(salt, 'hex'), pub.request).equals(rc.request_commit) && canon.responseCommit(Buffer.from(salt, 'hex'), pub.response).equals(rc.response_commit));
    report.calls.push({ label: 'Claude Code', id, seq: v.seq, index: v.index, model_reported: rc.model_reported, usage_in: rc.usage_in, usage_out: rc.usage_out, streamed: !!(rc.flags & FLAG.streamed) });
    cc++;
  }
  ok('Claude Code: its calls were sealed', cc >= 1, String(cc));
  report.claude_code = { calls: cc, salt_header_sent: true };
}

// 7. latency: TTFB through the gateway vs direct, streamed, same request (both under the budget guard)
const N = Number(args[args.indexOf('--latency') + 1]) || (args.includes('--latency') ? 4 : 0);
if (N) {
  const guard = labBudget({ ledger: LEDGER, agent: 'gateway', usd: Number(process.env.APOSTILLE_BUDGET_USD || 2), purpose: 'apostille gateway latency (direct)' });
  const ttfb = async (url, headers) => {
    const t0 = performance.now();
    const r = await fetch(url, { method: 'POST', headers, body: JSON.stringify(body({ stream: true })) });
    const rd = r.body.getReader();
    await rd.read();
    const t = performance.now() - t0;
    let all = '';
    for (;;) { const { done, value } = await rd.read(); if (done) break; all += Buffer.from(value).toString(); }
    return { t, all, id: r.headers.get('apostille-id') };
  };
  const via = [], direct = [];
  for (let i = 0; i < N; i++) {
    via.push((await ttfb(GW + '/v1/messages', ahead)).t);
    const why = guard.check(MODEL, 200, body());
    if (why) throw Error(why);
    const d = await ttfb('https://api.anthropic.com/v1/messages', ahead);
    const u = /"input_tokens":(\d+)/.exec(d.all), o = [...d.all.matchAll(/"output_tokens":(\d+)/g)].pop();
    guard.record(MODEL, { usageIn: Number(u?.[1] || 0), usageOut: Number(o?.[1] || 0) }, 'direct');
    direct.push(d.t);
  }
  const p50 = a => [...a].sort((x, y) => x - y)[Math.floor(a.length / 2)];
  report.latency = { n: N, ttfb_p50_via_ms: Math.round(p50(via)), ttfb_p50_direct_ms: Math.round(p50(direct)), added_p50_ms: Math.round(p50(via) - p50(direct)), via: via.map(Math.round), direct: direct.map(Math.round) };
  console.log('latency', JSON.stringify(report.latency));
}

// 8. the batches close (25 slots in this lab run, about 10 s): proofs for every call
let closed = 0;
for (let t = 0; t < 90 && closed < report.calls.length; t++) {
  await new Promise(r => setTimeout(r, 1000));
  closed = 0;
  for (const c of report.calls) { const v = await receipt(c.id); if (v.status === 'closed') { checkView(v, PROGRAM_ID); closed++; } }
}
ok('batches closed with signed heads and inclusion proofs', closed === report.calls.length, `${closed}/${report.calls.length}`);

// 9. the key is nowhere: heap snapshot of the gateway process, its logs, its data
const snapsBefore = new Set(fs.readdirSync(S).filter(f => f.endsWith('.heapsnapshot')));
child.kill('SIGUSR2');
let snap;
for (let i = 0; i < 300 && !snap; i++) {
  await new Promise(r => setTimeout(r, 200));
  snap = fs.readdirSync(S).find(f => f.endsWith('.heapsnapshot') && !snapsBefore.has(f));
  if (snap) for (let k = 0; k < 300; k++) { try { JSON.parse(fs.readFileSync(path.join(S, snap))); break; } catch { await new Promise(r => setTimeout(r, 200)); } }
}
ok('heap snapshot written', !!snap);
const needles = [Buffer.from(KEY), Buffer.from(KEY.slice(0, 24)), Buffer.from(KEY.slice(-24))];
const count = buf => needles.reduce((n, nd) => { let c = 0, o = 0; for (;;) { const i = buf.indexOf(nd, o); if (i < 0) break; c++; o = i + 1; } return n + c; }, 0);
let hits = { heap: 0, logs: 0, data: 0 };
if (snap) hits.heap = count(fs.readFileSync(path.join(S, snap)));
hits.logs = count(fs.readFileSync(path.join(S, 'gateway.out')));
const walk = d => fs.readdirSync(d, { withFileTypes: true }).flatMap(e => (e.isDirectory() ? walk(path.join(d, e.name)) : [path.join(d, e.name)]));
for (const f of walk(path.join(S, 'data'))) hits.data += count(fs.readFileSync(f));
report.key_hits = hits;
ok('provider key absent from the gateway heap snapshot', hits.heap === 0, `${hits.heap} hits`);
ok('provider key absent from the gateway logs', hits.logs === 0, `${hits.logs} hits`);
ok('provider key absent from the log store and meter', hits.data === 0, `${hits.data} hits`);
// control: the same search finds a known string that the heap does hold (so a zero is meaningful)
if (snap) ok('control: the snapshot search finds the notary id', fs.readFileSync(path.join(S, snap)).includes(Buffer.from(report.notary)));
if (snap) fs.rmSync(path.join(S, snap)); // the snapshot is scratch; the key was not in it, but no need to keep 30 MB

stop();
report.spent_today_usd = labBudget({ ledger: LEDGER, agent: 'gateway', usd: 2 }).spentToday();
fs.writeFileSync(path.join(S, 'report.json'), JSON.stringify(report, null, 1));
console.log(`calls sealed: ${report.calls.length}; spent today (gateway): $${report.spent_today_usd.toFixed(4)}; report ${path.join(S, 'report.json')}`);
