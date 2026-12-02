// Unit tests: strict JSON + JCS, receipt bytes, Merkle, SSE chunk-split invariance, assembly per provider, tab tokens, attestation.
import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { parseStrict, jcs } from '../src/json.mjs';
import * as R from '../src/receipt.mjs';
import { root, proof, verifyProof, node } from '../src/merkle.mjs';
import { SseParser } from '../src/sse.mjs';
import * as canon from '../src/canon.mjs';
import { b58encode, b58decode, b64u } from '../src/b58.mjs';
import { parseTabToken } from '../src/meter.mjs';
import { parseTdxQuote, replayRtmr, bindQuote } from '../src/attest.mjs';
import { decodeTx, buildTx, verifyTxSignatures } from '../src/soltx.mjs';
import { resolve } from '../src/providers.mjs';
import * as F from './lib/fixtures.mjs';
import { makeQuote } from './lib/quotes.mjs';

test('strict JSON refuses what would make two requests share a commit', () => {
  for (const bad of ['{"a":1,"a":2}', '"\\ud800"', '"\\udc00x"', '{"seed":9007199254740993}', '﻿{}', '{"__proto__":{}}', '[1,]', '{"a":1}x', '01', '1.', '"\u0001"', '{"a" 1}', 'nul']) {
    assert.throws(() => parseStrict(bad), /strict json/, bad);
  }
  assert.throws(() => parseStrict(Buffer.from([0x22, 0xff, 0x22])), /UTF-8/);
  assert.deepEqual(parseStrict('{"a":[1,2.5,-0,1e3,"x\\u00e9\\ud83d\\ude00"],"b":null,"c":true}'), { a: [1, 2.5, -0, 1000, 'xé😀'], b: null, c: true });
  assert.equal(parseStrict('9007199254740991'), 9007199254740991);
  assert.throws(() => parseStrict('1e30'), /2\^53/, 'AP-23: integral beyond 2^53 in any notation');
  assert.throws(() => parseStrict('12345678901234567890e0'), /2\^53/);
  assert.throws(() => parseStrict('1.5e300'), /2\^53/);
  assert.equal(parseStrict('1.5e-3'), 0.0015);
  assert.throws(() => parseStrict('1e400'), /out of range/);
  let deep = '';
  for (let i = 0; i < 130; i++) deep += '[';
  assert.throws(() => parseStrict(deep), /deep/);
});

test('JCS matches RFC 8785 examples', () => {
  // RFC 8785 §3.2.2 sorting example and §3.2.2.3 number serialization samples
  const v = parseStrict('{"\\u20ac":"Euro Sign","\\r":"Carriage Return","\\ufb33":"Hebrew Letter Dalet With Dagesh","1":"One","\\ud83d\\ude00":"Emoji: Grinning Face","\\u0080":"Control","\\u00f6":"Latin Small Letter O With Diaeresis"}');
  assert.equal(jcs(v), '{"\\r":"Carriage Return","1":"One","\u0080":"Control","\u00f6":"Latin Small Letter O With Diaeresis","\u20ac":"Euro Sign","\ud83d\ude00":"Emoji: Grinning Face","\ufb33":"Hebrew Letter Dalet With Dagesh"}');
  const nums = [[0, '0'], [-0, '0'], [1e21, '1e+21'], [1e-7, '1e-7'], [333333333.3333333, '333333333.3333333'], [5e-324, '5e-324'], [9007199254740992, '9007199254740992'], [0.000001, '0.000001']];
  for (const [n, s] of nums) assert.equal(jcs(n), s);
  assert.equal(jcs({ b: [true, null], a: 'x\n"' }), '{"a":"x\\n\\"","b":[true,null]}');
});

test('receipt bytes round-trip; leaf, promise, head sign and verify', () => {
  const { privateKey } = crypto.generateKeyPairSync('ed25519');
  const pub = R.rawPublicKey(privateKey);
  const r = {
    version: 1, notary: pub, batch_seq: 7n, leaf_index: 3, provider_id: 1, endpoint_id: 1, model_requested: 'claude-haiku-5-5', model_reported: 'claude-haiku-5-5',
    request_commit: Buffer.alloc(32, 1), response_commit: Buffer.alloc(32, 2), usage_in: 21, usage_out: 17, provider_request_id_hash: Buffer.alloc(32, 3),
    tls_spki_hash: Buffer.alloc(32, 4), after_blockhash: Buffer.alloc(32, 5), after_slot: 123456789n, t_start_ms: 1764633600000, t_end_ms: 1764633600500,
    tab: Buffer.alloc(32), flags: R.FLAG.salted | R.FLAG.streamed | R.gradeBits('B'),
  };
  const b = R.encodeReceipt(r);
  assert.equal(b.length, 1 + 32 + 8 + 4 + 2 + 2 + 17 + 17 + 32 * 2 + 4 + 4 + 32 * 3 + 8 * 3 + 32 + 2);
  const d = R.decodeReceipt(b);
  assert.equal(d.model_requested, 'claude-haiku-5-5');
  assert.equal(d.after_slot, '123456789');
  assert.deepEqual(R.encodeReceipt(d), b);
  assert.throws(() => R.decodeReceipt(Buffer.concat([b, Buffer.from([0])])), /trailing/);
  const leaf = R.leafOf(b);
  const P = Buffer.alloc(32, 0xaa);
  const D = Buffer.alloc(32, 0xdd);
  const pm = (index, issueSlot = 123456800n, programId = P, domain = D) => R.promiseMessage({ programId, domain, notary: pub, seq: 7n, index, leaf, issueSlot });
  assert.equal(pm(3).length, 167);
  assert.ok(!R.verify(pub, pm(3, 123456800n, P, Buffer.alloc(32, 0xee)), R.sign(privateKey, pm(3))), 'the cluster domain is signed (A2-09)');
  const sig = R.sign(privateKey, pm(3));
  assert.ok(R.verify(pub, pm(3), sig));
  assert.ok(!R.verify(pub, pm(4), sig));
  assert.ok(!R.verify(pub, pm(3, 123456801n), sig), 'issue slot is signed');
  assert.ok(!R.verify(pub, pm(3, 123456800n, Buffer.alloc(32, 0xbb)), sig), 'program id is signed (AP-01)');
  assert.equal(R.headMessage({ programId: P, domain: D, notary: pub, seq: 7n, size: 4, root: leaf, firstAfterSlot: 1n, lastAfterSlot: 2n }).length, 172);
  const reserved = Buffer.from(b); reserved[reserved.length - 1] = 1;
  assert.throws(() => R.decodeReceipt(reserved), /reserved/);
  const g3 = Buffer.from(b); g3[g3.length - 2] = 3 << 3;
  assert.throws(() => R.decodeReceipt(g3), /grade 3/);
  assert.equal(R.gradeOf(r.flags), 'B');
  // a model string over 64 bytes is cut at a character boundary
  const long = 'é'.repeat(40); // 80 bytes
  const cut = R.boundedUtf8(long);
  assert.equal(cut.length, 64);
  assert.equal(cut.toString('utf8'), 'é'.repeat(32));
  assert.equal(R.boundedUtf8('a' + 'é'.repeat(40)).length, 63);
});

test('Merkle: RFC 9162 root and proofs for sizes 1..33', () => {
  const ref = L => (L.length === 1 ? L[0] : (() => { let k = 1; while (k * 2 < L.length) k *= 2; return node(ref(L.slice(0, k)), ref(L.slice(k))); })());
  for (let n = 1; n <= 33; n++) {
    const L = Array.from({ length: n }, (_, i) => R.sha256(Buffer.from([0]), Buffer.from('leaf' + i)));
    const rt = root(L);
    assert.deepEqual(rt, ref(L));
    for (let i = 0; i < n; i++) {
      const p = proof(L, i);
      assert.ok(verifyProof(L[i], i, n, p, rt), `n=${n} i=${i}`);
      if (n > 1) assert.ok(!verifyProof(L[(i + 1) % n], i, n, p, rt));
    }
  }
});

test('SSE parser: every split of the byte stream gives the same events', () => {
  const text = F.anthropic.stream().replace(/\n/g, '\r\n') + ': comment\r\n\r\n' + 'data: tail\rdata: two\r\r';
  const bytes = Buffer.from('é' + text.slice(1) + 'data: 😀\n\n'); // multi-byte characters across splits
  const run = splits => {
    const ev = [];
    const p = new SseParser(e => ev.push(e));
    let o = 0;
    for (const s of splits) { p.push(bytes.subarray(o, s)); o = s; }
    p.push(bytes.subarray(o));
    p.end();
    return JSON.stringify(ev);
  };
  const want = run([]);
  for (let k = 0; k < 300; k++) {
    const cuts = Array.from({ length: 1 + (k % 9) }, () => Math.floor(Math.random() * bytes.length)).sort((a, b) => a - b);
    assert.equal(run(cuts), want);
  }
  for (let i = 0; i < bytes.length; i++) assert.equal(run([i]), want);
  assert.ok(want.includes('"data":"tail\\ntwo"'));
});

function assemble(endpoint, text) {
  const a = canon.assembler(endpoint);
  const p = new SseParser(e => a.event(e));
  p.push(Buffer.from(text)); p.end();
  return a.finish();
}

test('assembly: a stream commits like its non-streaming answer (Anthropic, Chat, Responses, Google)', () => {
  const salt = Buffer.alloc(32, 9);
  const cases = [
    ['anthropic.messages', F.anthropic.stream(), F.anthropic.message],
    ['chat.completions', F.chat.stream(), F.chat.completion],
    ['responses', F.responses.stream(), F.responses.response],
    ['google.generateContent', F.google.stream(), F.google.response],
  ];
  for (const [ep, text, full] of cases) {
    const a = assemble(ep, text);
    assert.equal(a.incomplete, false, ep);
    assert.equal(a.error, undefined, ep);
    assert.equal(jcs(a.body), jcs(full), ep);
    const env = canon.responseEnvelopeStream(200, a);
    assert.deepEqual(canon.responseCommit(salt, env), canon.responseCommit(salt, { v: 1, status: 200, body: full }), ep);
  }
  const t = assemble('anthropic.messages', F.anthropic.thinkingStream());
  assert.equal(t.body.content[0].signature, 'EqQBCkYIBxgCKkA');
  assert.equal(t.body.content[1].citations.length, 1);
  assert.equal(t.body.content[1].text, 'Ink dries.');
  const e = assemble('anthropic.messages', F.anthropic.errorStream());
  assert.equal(e.error.error.type, 'overloaded_error');
  assert.equal(e.incomplete, true);
  const cut = assemble('chat.completions', F.chat.stream().split('\n\n').slice(0, 3).join('\n\n') + '\n\n');
  assert.equal(cut.incomplete, true);
  assert.equal(cut.body.choices[0].message.content, 'Sealed hello.');
});

test('request envelope drops transport fields, credentials and non-semantic headers', () => {
  const body = { model: 'claude-haiku-5-5', max_tokens: 10, stream: true, messages: [{ role: 'user', content: 'hi' }] };
  const env = canon.requestEnvelope({ provider: 'anthropic', endpoint: 'anthropic.messages', model: 'claude-haiku-5-5', headers: { 'x-api-key': 'sk-secret', 'anthropic-version': '2023-06-01', 'user-agent': 'x' }, query: '?beta=true', body });
  assert.deepEqual(env, { v: 1, provider: 'anthropic', endpoint: 'anthropic.messages', model: 'claude-haiku-5-5', headers: { 'anthropic-version': '2023-06-01' }, query: { beta: 'true' }, body: { model: 'claude-haiku-5-5', max_tokens: 10, messages: [{ role: 'user', content: 'hi' }] } });
  assert.ok(!jcs(env).includes('sk-secret'));
  const g = canon.requestEnvelope({ provider: 'google', endpoint: 'google.generateContent', model: 'gemini-x', headers: { 'x-goog-api-key': 'k' }, query: '?key=k&alt=sse', body: { contents: [] } });
  assert.deepEqual(g.query, { alt: 'sse' }, 'only the credential is left out (A2-15)');
  assert.throws(() => canon.requestEnvelope({ provider: 'google', endpoint: 'google.generateContent', model: 'g', query: '?mode=a&mode=b', body: {} }), /repeated/);
  assert.throws(() => canon.requestEnvelope({ provider: 'google', endpoint: 'google.generateContent', model: 'g', query: { mode: 'a' }, body: {} }), /raw query string/);
});

test('extract: usage, reported model (OpenRouter routed provider), request id', () => {
  assert.deepEqual(canon.extract('anthropic.messages', 'anthropic', F.anthropic.message), { usageIn: 21, usageOut: 17, modelReported: 'claude-haiku-5-5', bodyId: 'msg_01TestApostille' });
  assert.equal(canon.extract('chat.completions', 'openrouter', { ...F.chat.completion, provider: 'Anthropic', model: 'anthropic/claude-haiku-5-5' }).modelReported, 'anthropic/claude-haiku-5-5@Anthropic');
  assert.deepEqual(canon.extract('google.generateContent', 'google', F.google.response).usageOut, 4);
  const rid = canon.requestIdHash('anthropic', { 'request-id': 'req_1' }, 'msg_x');
  assert.equal(rid.id, 'req_1');
  assert.equal(canon.requestIdHash('openrouter', {}, 'gen-1').id, 'gen-1');
  assert.deepEqual(canon.requestIdHash('openai', {}, '').hash, Buffer.alloc(32));
});

test('routes: every provider and the root Anthropic path', () => {
  assert.equal(resolve('POST', '/v1/messages').endpoint, 'anthropic.messages');
  assert.equal(resolve('POST', '/anthropic/v1/messages').upstreamPath, '/v1/messages');
  assert.equal(resolve('POST', '/anthropic/v1/chat/completions').endpoint, 'chat.completions');
  assert.equal(resolve('POST', '/openai/v1/responses').endpoint, 'responses');
  const g = resolve('POST', '/google/v1beta/models/gemini-2.5-flash:streamGenerateContent');
  assert.deepEqual([g.endpoint, g.pathModel, g.pathStream], ['google.generateContent', 'gemini-2.5-flash', true]);
  assert.equal(resolve('POST', '/openrouter/api/v1/chat/completions').upstreamPath, '/api/v1/chat/completions');
  assert.equal(resolve('POST', '/xai/v1/messages').endpoint, 'anthropic.messages');
  assert.equal(resolve('GET', '/v1/models').sealed, false);
  assert.equal(resolve('POST', '/v1/messages/count_tokens').sealed, false);
  assert.equal(resolve('GET', '/v1/messages').error, 'method');
  assert.equal(resolve('POST', '/openai/v1/files'), null);
  assert.equal(resolve('POST', '/evil.example/v1/messages'), null);
});

test('tab token: session key signature, 136 bytes', () => {
  const { privateKey } = crypto.generateKeyPairSync('ed25519');
  const sp = R.rawPublicKey(privateKey);
  const tab = Buffer.alloc(32, 7);
  const exp = Buffer.alloc(8); exp.writeBigUInt64LE(5000n);
  const sig = R.sign(privateKey, R.tabMessage(Buffer.alloc(32, 1), Buffer.alloc(32, 9), tab, sp, 5000n));
  const tok = b64u(Buffer.concat([tab, sp, exp, sig]));
  const t = parseTabToken(tok, Buffer.alloc(32, 1), Buffer.alloc(32, 9));
  assert.throws(() => parseTabToken(tok, Buffer.alloc(32, 2), Buffer.alloc(32, 9)), /signature/, 'audience bound (AP-17)');
  assert.throws(() => parseTabToken(tok, Buffer.alloc(32, 1), Buffer.alloc(32, 8)), /signature/, 'cluster bound (A2-09)');
  assert.equal(t.expiresSlot, 5000n);
  const bad = Buffer.concat([tab, sp, exp, sig]); bad[100] ^= 1;
  assert.throws(() => parseTabToken(b64u(bad), Buffer.alloc(32, 1), Buffer.alloc(32, 9)), /signature/);
  assert.throws(() => parseTabToken('abc', Buffer.alloc(32, 1), Buffer.alloc(32, 9)), /136/);
});

test('attestation: TDX quote parse, report_data binding, RTMR3 replay', () => {
  const rd = R.notaryReportData(Buffer.alloc(32, 1), Buffer.alloc(32, 2));
  const { quote, events } = makeQuote(rd);
  const q = parseTdxQuote(quote);
  assert.equal(q.version, 4);
  assert.deepEqual(q.body.reportData, rd);
  const b = bindQuote({ quote, events }, rd);
  assert.equal(b.platform, 'TDX');
  assert.equal(b.eventDigestsMatch, true);
  assert.equal(b.composeHash, 'c0'.repeat(32));
  assert.throws(() => bindQuote({ quote, events }, R.notaryReportData(Buffer.alloc(32, 1), Buffer.alloc(32, 3))), /report_data/);
  const tampered = events.map((e, i) => (i === 1 ? { ...e, digest: '00'.repeat(48) } : e));
  assert.throws(() => bindQuote({ quote, events: tampered }, rd), /RTMR3/);
  assert.equal(replayRtmr([]).length, 48);
});

test('solana tx codec: build, decode, verify', () => {
  const { privateKey } = crypto.generateKeyPairSync('ed25519');
  const pub = R.rawPublicKey(privateKey);
  const s = { pub, sign: m => R.sign(privateKey, m) };
  const raw = buildTx({ signers: [s], recentBlockhash: Buffer.alloc(32, 3), ixs: [{ programId: 'TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA', data: Buffer.from([13, 1, 0, 0, 0, 0, 0, 0, 0, 6]), keys: [
    { pubkey: Buffer.alloc(32, 9), isSigner: false, isWritable: true }, { pubkey: Buffer.alloc(32, 8), isSigner: false, isWritable: false },
    { pubkey: Buffer.alloc(32, 7), isSigner: false, isWritable: false }, { pubkey: pub, isSigner: true, isWritable: false }] }] });
  const tx = decodeTx(raw);
  assert.ok(verifyTxSignatures(tx));
  assert.equal(tx.keys.length, 5);
  assert.ok(tx.isWritable(1) && !tx.isWritable(4));
  raw[raw.length - 1] ^= 1;
  assert.ok(!verifyTxSignatures(decodeTx(raw)));
  assert.equal(b58encode(b58decode('11' + b58encode(Buffer.from([1, 2])))), '11' + b58encode(Buffer.from([1, 2])));
});

test('AP-22: hostile upstream indexes are dropped and the answer is marked incomplete', () => {
  const ev = (o) => `event: ${o.type}\ndata: ${JSON.stringify(o)}\n\n`;
  const start = { type: 'message_start', message: { id: 'm', type: 'message', role: 'assistant', model: 'x', content: [], usage: {} } };
  for (const idx of ['__proto__', 'length', 4e8, -1, 1.5, 4096]) {
    const text = ev(start) + ev({ type: 'content_block_start', index: idx, content_block: { type: 'text', text: '' } })
      + ev({ type: 'content_block_delta', index: idx, delta: { type: 'text_delta', text: 'pwn' } }) + ev({ type: 'message_stop' });
    const a = assemble('anthropic.messages', text);
    assert.equal(a.incomplete, true, String(idx));
    assert.equal(a.body.content.length, 0);
  }
  assert.equal([].text, undefined);
  assert.equal(Object.prototype.text, undefined);
  const chat = `data: ${JSON.stringify({ id: 'c', choices: [{ index: '__proto__', delta: { content: 'x' } }, { index: 0, delta: { tool_calls: [{ index: 1e9, function: { arguments: 'a' } }] } }] })}\n\n`;
  const c = assemble('chat.completions', chat);
  assert.equal(c.incomplete, true);
  assert.equal(c.body.choices.length, 1);
  const g = assemble('google.generateContent', `data: ${JSON.stringify({ candidates: [{ index: 'constructor', content: { parts: [{ text: 'x' }] } }] })}\n\n`);
  assert.equal(g.incomplete, true);
  assert.equal(g.body.candidates.length, 0);
});

test('FZ-01: a model string starting with U+FEFF survives decode/encode; one SSE BOM is stripped, not two', () => {
  const r = { version: 1, notary: Buffer.alloc(32, 1), batch_seq: 1n, leaf_index: 0, provider_id: 1, endpoint_id: 1, model_requested: '\ufeffm', model_reported: '\ufeff',
    request_commit: Buffer.alloc(32), response_commit: Buffer.alloc(32), usage_in: 0, usage_out: 0, provider_request_id_hash: Buffer.alloc(32), tls_spki_hash: Buffer.alloc(32),
    after_blockhash: Buffer.alloc(32), after_slot: 1n, t_start_ms: 0, t_end_ms: 0, tab: Buffer.alloc(32), flags: 2 };
  const b = R.encodeReceipt(r);
  const d = R.decodeReceipt(b);
  assert.equal(d.model_requested, '\ufeffm');
  assert.equal(d.model_reported, '\ufeff');
  assert.deepEqual(R.encodeReceipt(d), b);
  const ev = [];
  const p = new SseParser(e => ev.push(e));
  p.push(Buffer.from('\ufeff\ufeffdata: x\n\n')); p.end();
  assert.equal(ev.length, 0, 'the second BOM makes the first field name unknown, as in browsers');
  const ev2 = [];
  const p2 = new SseParser(e => ev2.push(e));
  const bytes = Buffer.from('\ufeffdata: \ufeffy\n\n');
  p2.push(bytes.subarray(0, 1)); p2.push(bytes.subarray(1)); p2.end();
  assert.deepEqual(ev2.map(e => e.data), ['\ufeffy']);
});

test('chain tab source: Tab and Holder decoded from account bytes (IDL layout), holder found by PDA', async () => {
  const { ChainTabSource, findProgramAddress } = await import('../src/chain.mjs');
  const program = crypto.createHash('sha256').update('prog').digest();
  const owner = Buffer.alloc(32, 5);
  const [tab] = findProgramAddress([Buffer.from('tab'), owner, Buffer.alloc(8)], program);
  const [holder] = findProgramAddress([Buffer.from('holder'), owner], program);
  const disc = n => crypto.createHash('sha256').update('account:' + n).digest().subarray(0, 8);
  const u64 = v => { const b = Buffer.alloc(8); b.writeBigUInt64LE(BigInt(v)); return b; };
  const u32 = v => { const b = Buffer.alloc(4); b.writeUInt32LE(v); return b; };
  const meters = Buffer.concat([u32(3), u64(10), u64(2), u64(100), u64(50), ...Array(3).fill(Buffer.concat([u32(0), u64(0), u64(0), u64(0), u64(0)]))]);
  const tabData = Buffer.concat([disc('Tab'), owner, u64(0), Buffer.alloc(32), u64(1_000_000), u64(200_000), u64(50_000), Buffer.alloc(32, 9), u64(500_000), u64(7), u64(100_000), Buffer.from([1]), u64(0), u64(1234), meters, Buffer.from([254])]);
  const holderData = Buffer.concat([disc('Holder'), owner, tab, u64(99999), u64(7), u32(12), Buffer.alloc(32, 1), Buffer.from([253])]);
  const progB58 = b58encode(program);
  const accounts = { [b58encode(tab)]: tabData, [b58encode(holder)]: holderData };
  let reads = 0;
  const fetchImpl = async (url, o) => {
    reads++;
    const j = JSON.parse(o.body);
    const d = accounts[j.params[0]];
    return { json: async () => ({ result: { value: d ? { data: [d.toString('base64'), 'base64'], owner: progB58, lamports: 1 } : null } }) };
  };
  const src = new ChainTabSource({ rpc: 'http://x', programId: program, fetchImpl });
  const t = await src.get(b58encode(tab));
  assert.equal(t.deposit, 1_000_000n);
  assert.equal(t.settled, 200_000n);
  assert.equal(t.minGrade, 1);
  assert.equal(t.openedSlot, 1234n);
  assert.deepEqual(t.meters[0], { notary: 3, paid: 10n, exempt: 2n, tokensIn: 100n, tokensOut: 50n });
  assert.equal(t.bump, 254);
  assert.equal(t.holder.untilSlot, 99999n);
  assert.equal(t.holder.usedToday, 12);
  await src.get(b58encode(tab));
  assert.equal(reads, 2, 'cached');
});

test('FZ-02: verifyProof refuses negative, fractional and out-of-range indexes', () => {
  const L = Array.from({ length: 8 }, (_, i) => R.sha256(Buffer.from([0]), Buffer.from('l' + i)));
  const rt = root(L);
  const p = proof(L, 7);
  assert.ok(verifyProof(L[7], 7, 8, p, rt));
  for (const i of [-1, -9, 7.5, 8, NaN, '7', 2 ** 53]) assert.equal(verifyProof(L[7], i, 8, p, rt), false, String(i));
  assert.equal(verifyProof(L[0], -1, 1, [], L[0]), false, 'a 1-leaf tree at index -1');
  assert.equal(verifyProof(L[0], 0, 1, [], L[0]), true);
  assert.equal(verifyProof(L[7], 7, 8, [...p, ...Array(30).fill(rt)], rt), false, 'paths longer than 32');
});

test('A2-04/A2-05: one notary per tab; no paid or exempt call without a meter slot this notary can settle', async () => {
  const fs = await import('node:fs');
  const path = await import('node:path');
  const os = await import('node:os');
  const { Meter, FileTabSource } = await import('../src/meter.mjs');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'meter-'));
  const program = Buffer.alloc(32, 1);
  const { privateKey } = crypto.generateKeyPairSync('ed25519');
  const sp = R.rawPublicKey(privateKey);
  const nk = crypto.generateKeyPairSync('ed25519').privateKey;
  const notary = { pub: R.rawPublicKey(nk), programId: program, domain: Buffer.alloc(32, 4), grade: 'B', sign: m => R.sign(nk, m) };
  const tab = Buffer.alloc(32, 7), tabB58 = b58encode(tab);
  const exp = Buffer.alloc(8); exp.writeBigUInt64LE(10_000n);
  const token = b64u(Buffer.concat([tab, sp, exp, R.sign(privateKey, R.tabMessage(program, Buffer.alloc(32, 4), tab, sp, 10_000n))]));
  const file = path.join(dir, 'tabs.json');
  const put = meters => fs.writeFileSync(file, JSON.stringify({ [tabB58]: { session_key_hash: R.sha256(sp).toString('hex'), deposit: '10000000', settled: '0', fee: '50000', daily_cap: '10000000', opened_slot: '5', meters } }));
  const m = new Meter({ dir: path.join(dir, 'm'), tabs: new FileTabSource(file), notary, notaryIndex: 2 });
  const slot = (n, paid = 1) => ({ notary: n, paid: String(paid), exempt: '0', tokens_in: '0', tokens_out: '0' });
  put([slot(1)]);
  await assert.rejects(m.authorize(token, 100), e => e.code === 'tab_other_notary');
  put([slot(3, 0)]); // our own slot (index 2 + 1)
  const t1 = await m.authorize(token, 100); m.release(t1);
  put([slot(0, 0), slot(0, 0)]);
  const t2 = await m.authorize(token, 100); m.release(t2);
  put([slot(4), slot(5), slot(6), slot(7)]);
  await assert.rejects(m.authorize(token, 100), e => e.code === 'tab_other_notary' || e.code === 'tab_meter_full');
  // more than maxUnsettled calls nobody settled: refused (the verifier's settler settles at half of it)
  const m2 = new Meter({ dir: path.join(dir, 'm2'), tabs: new FileTabSource(file), notary, notaryIndex: 2, maxUnsettled: 2 });
  put([slot(3, 0)]);
  const ts = [await m2.authorize(token, 100), await m2.authorize(token, 100)];
  await assert.rejects(m2.authorize(token, 100), e => e.code === 'unsettled');
  ts.forEach(t => m2.release(t));
});
