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
  const meters = Buffer.concat([u32(3), u64(10), u64(2), u64(100), u64(50), u64(700_000), u64(500_000), ...Array(3).fill(Buffer.concat([u32(0), u64(0), u64(0), u64(0), u64(0), u64(0), u64(0)]))]);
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
  assert.deepEqual(t.meters[0], { notary: 3, paid: 10n, exempt: 2n, tokensIn: 100n, tokensOut: 50n, reserved: 700_000n, charged: 500_000n });
  assert.equal(tabData.length, 8 + 32 + 8 + 32 + 8 * 3 + 32 + 8 * 3 + 1 + 8 + 8 + 4 * 52 + 1, 'Tab account = 386 B with 52 B meters');
  await assert.rejects(new ChainTabSource({ rpc: 'http://y', programId: program, fetchImpl: async () => ({ json: async () => ({ result: { value: { data: [tabData.subarray(0, tabData.length - 16).toString('base64'), 'base64'], owner: progB58, lamports: 1 } } }) }) }).get(b58encode(tab)), /out of range|size/, 'an old-layout Tab is refused, not misread');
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

test('reserve rule vectors (A2-04 + A2-19 + FZ-17): max_reserved = reserved + min(free, daily cap left, 500 calls - unspent)', async () => {
  const fs = await import('node:fs');
  const { maxReserved, RESERVE_MAX_CALLS } = await import('../src/meter.mjs');
  const run = rule => {
    assert.equal(BigInt(rule.max_calls), RESERVE_MAX_CALLS);
    for (const c of rule.cases) {
      const meters = c.meters.map(m => ({ reserved: BigInt(m.reserved), charged: BigInt(m.charged) }));
      const tab = { deposit: BigInt(c.deposit), settled: BigInt(c.settled), dailyCap: BigInt(c.daily_cap), day: BigInt(c.day), spentToday: BigInt(c.spent_today), meters };
      const fee = BigInt(c.fee_tab) < BigInt(c.fee_config) ? BigInt(c.fee_tab) : BigInt(c.fee_config);
      assert.equal(String(maxReserved(tab, meters[c.slot], { fee, day: BigInt(c.now_day) })), c.max_reserved, c.label || JSON.stringify(c));
    }
    return rule.cases.length;
  };
  assert.equal(run(JSON.parse(fs.readFileSync(new URL('./vectors/reserve-rule.json', import.meta.url), 'utf8'))), 11);
  // the program's own cases of the same rule (program/test/vectors.json `reserve_rule`: {deposit, settled, others = the other
  // notaries' unspent, mine = this notary's unspent, add, fee, reservedToday, dailyCap, result: null = accepted | the error})
  const pv = new URL('../../program/test/vectors.json', import.meta.url);
  const V = fs.existsSync(pv) ? JSON.parse(fs.readFileSync(pv, 'utf8')) : {};
  if (V.reserve_rule) {
    assert.equal(BigInt(V.reserve_rule.max_calls), RESERVE_MAX_CALLS);
    let n = 0;
    for (const c of V.reserve_rule.cases) {
      const mine = { reserved: BigInt(c.mine), charged: 0n }, others = { reserved: BigInt(c.others), charged: 0n };
      const tab = { deposit: BigInt(c.deposit), settled: BigInt(c.settled), dailyCap: BigInt(c.dailyCap), day: 3n, spentToday: BigInt(c.reservedToday), meters: [mine, others] };
      const most = maxReserved(tab, mine, { fee: BigInt(c.fee), day: 3n }) - mine.reserved;
      const add = BigInt(c.add);
      assert.equal(add > 0n && add <= most, c.result === null, `program case ${JSON.stringify(c)}: the gateway's most is ${most}`);
      n++;
    }
    assert.ok(n >= 8);
  }
});

test('A2-04/A2-16/A2-19/FZ-17: paid calls only inside the on-chain reservation; small proportional steps; daily cap and 500-call cap respected', async () => {
  const fs = await import('node:fs');
  const path = await import('node:path');
  const os = await import('node:os');
  const { Meter, FileTabSource, maxReserved } = await import('../src/meter.mjs');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'meter-'));
  const program = Buffer.alloc(32, 1), domain = Buffer.alloc(32, 4);
  const { privateKey } = crypto.generateKeyPairSync('ed25519');
  const sp = R.rawPublicKey(privateKey);
  const mk = () => { const nk = crypto.generateKeyPairSync('ed25519').privateKey; return { pub: R.rawPublicKey(nk), programId: program, domain, grade: 'B', sign: m => R.sign(nk, m) }; };
  const tab = Buffer.alloc(32, 7), tabB58 = b58encode(tab);
  const exp = Buffer.alloc(8); exp.writeBigUInt64LE(10_000n);
  const token = b64u(Buffer.concat([tab, sp, exp, R.sign(privateKey, R.tabMessage(program, domain, tab, sp, 10_000n))]));
  const file = path.join(dir, 'tabs.json');
  // deposit worth 20 calls (fee 50,000); slot 100 is day 0
  const put = (meters, extra = {}) => fs.writeFileSync(file, JSON.stringify({ [tabB58]: { session_key_hash: R.sha256(sp).toString('hex'), deposit: '1000000', settled: '0', fee: '50000', daily_cap: '100000000000', opened_slot: '5', meters, ...extra } }));
  const slot = (n, o = {}) => ({ notary: n, paid: '0', exempt: '0', tokens_in: '0', tokens_out: '0', reserved: '0', charged: '0', ...o });
  let dirs = 0;
  const meter = (idx, o = {}) => new Meter({ dir: path.join(dir, 'm' + dirs++), tabs: new FileTabSource(file, { notaryIndex: idx }), notary: mk(), ...o });
  const leaf = Buffer.alloc(32, 9);
  const admit = async (m, n) => { let k = 0; for (let i = 0; i < n; i++) { try { m.charge(await m.authorize(token, 100), leaf); k++; } catch (e) { return [k, e.code]; } } return [k, null]; };

  // no reservation yet: no paid call; the offer is a signed cumulative reserve message for a small step (a quarter of what is free)
  put([]);
  const A = meter(0), B = meter(1, { reserveCalls: 2 });
  assert.deepEqual(await admit(A, 1), [0, 'tab_reserve']);
  const oA = await A.reserveFor(token, 100);
  assert.equal(oA.needed, true);
  assert.equal(oA.reserved, String(5 * 50_000), 'a 20-call tab is asked for 5 calls, not for all 20 (A2-16 residual)');
  const msg = R.reserveMessage({ programId: program, domain, tab, generation: 5n, reserved: 250_000n });
  assert.equal(oA.reserve_msg, msg.toString('hex'));
  assert.ok(R.verify(A.notary.pub, msg, Buffer.from(oA.reserve_sig, 'hex')));
  assert.equal((await B.reserveFor(token, 100)).reserved, String(2 * 50_000), 'the step is at most APOSTILLE_RESERVE_CALLS');
  // a big tab: the step is capped by reserveCalls (200), not by the quarter
  put([], { deposit: '1000000000' });
  assert.equal((await meter(0).reserveFor(token, 100)).reserved, String(200 * 50_000));

  // A holds 5 calls, B 2: each admits its own part, then asks again
  put([slot(1, { reserved: '250000' }), slot(2, { reserved: '100000' })]);
  assert.deepEqual(await admit(A, 30), [5, 'tab_reserve']);
  assert.deepEqual(await admit(B, 30), [2, 'tab_reserve']);
  assert.equal((await A.reserveFor(token, 100)).reserved, String(250_000 + 3 * 50_000), 'cumulative; a quarter of the 13 free calls');
  // the last calls of a tab stay reservable, one at a time
  put([slot(1, { reserved: '950000', charged: '950000', paid: '19' })], { settled: '950000' });
  const L = meter(0);
  assert.equal((await L.reserveFor(token, 100)).reserved, String(1_000_000));
  put([slot(1, { reserved: '1000000', charged: '950000', paid: '19' })], { settled: '950000' });
  assert.deepEqual(await admit(L, 5), [1, 'tab_empty']);
  // nothing free (others hold it): tab_empty and no offer
  put([slot(1, { reserved: '250000' }), slot(2, { reserved: '750000' })]);
  const X = meter(0);
  assert.deepEqual(await admit(X, 30), [5, 'tab_empty']);
  assert.equal((await X.reserveFor(token, 100)).needed, false);

  // A2-19: the daily cap is taken at reserve: with the cap used up today there is no offer, 402 tab_daily_cap; a new day frees it
  put([slot(1, { reserved: '100000' })], { daily_cap: '100000', day: '0', spent_today: '100000' });
  const Cp = meter(0);
  assert.deepEqual(await admit(Cp, 30), [2, 'tab_daily_cap']);
  assert.equal((await Cp.reserveFor(token, 100)).needed, false, 'no offer the program would refuse (OverDailyCap)');
  const used = slot(1, { reserved: '100000', charged: '100000', paid: '2' });
  put([used], { settled: '100000', daily_cap: '100000', day: '0', spent_today: '50000' });
  assert.equal((await meter(0).reserveFor(token, 100)).reserved, String(150_000), 'only what the cap leaves today');
  const tomorrow = b64u(Buffer.concat([tab, sp, (() => { const e = Buffer.alloc(8); e.writeBigUInt64LE(900_000n); return e; })(), R.sign(privateKey, R.tabMessage(program, domain, tab, sp, 900_000n))]));
  put([used], { settled: '100000', daily_cap: '100000', day: '0', spent_today: '100000' });
  assert.equal((await meter(0).reserveFor(tomorrow, 216_000 + 5)).reserved, String(200_000), 'day 1: the cap counts from zero');

  // FZ-17: one notary holds at most 500 calls' worth unspent; with all of it unsettled it must settle before reserving more
  put([slot(1, { reserved: '25000000' })], { deposit: '1000000000' });
  const Z = meter(0);
  assert.deepEqual(await admit(Z, 600), [500, 'unsettled']);
  assert.equal((await Z.reserveFor(token, 100)).needed, false, 'no offer the program would refuse (NoAllowance)');
  put([slot(1, { reserved: '25000000', charged: '20000000', paid: '400' })], { deposit: '1000000000', settled: '20000000' });
  const z2 = await Z.reserveFor(token, 100);
  const t1 = await new FileTabSource(file).get(tabB58);
  assert.equal(z2.reserved, String(25_000_000 + 200 * 50_000), 'after settling 400 calls: one more step');
  assert.ok(BigInt(z2.reserved) <= maxReserved(t1, t1.meters[0], { fee: 50_000n, day: 0n }));
  put([slot(1, { reserved: '25000000', charged: '2500000', paid: '50' })], { deposit: '1000000000', settled: '2500000' });
  assert.equal((await Z.reserveFor(token, 100)).reserved, String(25_000_000 + 50 * 50_000), 'never past 500 calls unspent: 50 settled, 50 more');

  // /meter offers the top-up only for tabs this gateway served
  put([slot(1, { reserved: '250000' })]);
  const S = meter(0);
  assert.equal(await S.offerKnown(tabB58, 100), null);
  assert.deepEqual(await admit(S, 30), [5, 'tab_reserve']);
  assert.equal((await S.offerKnown(tabB58, 100)).reserved, String(250_000 + 3 * 50_000));

  // in-flight calls hold room: with room for 1 call, two concurrent authorisations give one ticket
  put([slot(2, { reserved: '50000' })]);
  const C = meter(1);
  const both = await Promise.allSettled([C.authorize(token, 100), C.authorize(token, 100)]);
  assert.deepEqual(both.map(x => x.status).sort(), ['fulfilled', 'rejected']);

  // A2-05: four slots held by others, none ours: refused
  put([slot(4, { reserved: '1' }), slot(5), slot(6), slot(7)]);
  assert.deepEqual(await admit(meter(0), 1), [0, 'tab_meter_full']);
  // A2-24: the source is asked every time: a notary that stops being active admits nothing from then on
  put([slot(1, { reserved: '500000' })]);
  let active = true;
  const src = new FileTabSource(file);
  const D = new Meter({ dir: path.join(dir, 'd'), tabs: { get: (...a) => src.get(...a), notaryIndex: async () => (active ? 0 : null) }, notary: mk() });
  assert.deepEqual(await admit(D, 2), [2, null]);
  active = false;
  assert.deepEqual(await admit(D, 1), [0, 'notary_inactive']);
  assert.equal(await D.offerKnown(tabB58, 100), null, 'and signs no reservation');
  // the program's params come from the source when it has them (set_params must not desync the offers)
  put([]);
  const P = new Meter({ dir: path.join(dir, 'p'), tabs: { get: (...a) => src.get(...a), notaryIndex: async () => 0, params: async () => ({ feePerCall: 10_000n, daySlots: 50n, exemptQuota: 7 }) }, notary: mk() });
  assert.equal((await P.reserveFor(token, 100)).reserved, String(25 * 10_000), 'fee 10,000 from Config: 100 calls free, a quarter');
  assert.deepEqual([P.daySlots, P.exemptQuota], [50n, 7]);
  // unsettled cap (the verifier's settler settles at half of it)
  put([slot(1, { reserved: '500000' })]);
  const E = meter(0, { maxUnsettled: 2 });
  assert.deepEqual(await admit(E, 5), [2, 'unsettled']);
  // a meter that lost its file continues from the chain's counts (a settle message never goes backwards)
  put([slot(1, { reserved: '500000', charged: '250000', paid: '5', exempt: '2', tokens_in: '70', tokens_out: '30' })], { settled: '250000' });
  const F = meter(0);
  assert.deepEqual((await admit(F, 30))[0], 5, 'room = unspent 250,000 = 5 calls');
  const fv = F.view(tabB58);
  assert.deepEqual([fv.paid_calls, fv.exempt_calls, fv.tokens_in], ['10', '2', '70']);
  // a lab file tab without `meters` is reserved for the lab notary up to its deposit and daily cap
  const lab = o => fs.writeFileSync(file, JSON.stringify({ [tabB58]: { session_key_hash: R.sha256(sp).toString('hex'), deposit: '100000', settled: '0', fee: '50000', daily_cap: '10000000', opened_slot: '6', ...o } }));
  lab({});
  assert.deepEqual(await admit(meter(0), 5), [2, 'tab_empty']);
  lab({ deposit: '1000000', daily_cap: '150000' });
  assert.deepEqual(await admit(meter(0), 5), [3, 'tab_daily_cap']);
});
