#!/usr/bin/env node
// Canonicalisation vectors (CONTRACT §4): for every endpoint shape and provider, the request envelope, the response envelope (buffered
// and assembled from a stream), and both commits under a fixed salt. The SDK and the fuzz part recompute these byte for byte.
// `node scripts/vectors.mjs` writes test/vectors/canon.json; `--check` fails on any difference.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import * as canon from '../src/canon.mjs';
import { SseParser } from '../src/sse.mjs';
import { jcs, parseStrict } from '../src/json.mjs';
import { resolve } from '../src/providers.mjs';
import * as F from '../test/lib/fixtures.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const out = path.resolve(here, '../test/vectors/canon.json');
const salt = Buffer.from('a5'.repeat(32), 'hex');
const H = { 'anthropic-version': '2023-06-01', 'anthropic-beta': 'files-api-2025-04-14', 'x-api-key': 'never-committed', authorization: 'Bearer never-committed', 'user-agent': 'not-semantic' };
const cases = [
  ['anthropic messages', '/v1/messages', '', { model: 'claude-haiku-5-5', max_tokens: 64, stream: true, messages: [{ role: 'user', content: 'café ☕ "quoted"  ' }], metadata: { user_id: 'u1' } }, F.anthropic.stream(), F.anthropic.message],
  ['anthropic messages thinking + citations', '/anthropic/v1/messages', '?beta=true', { model: 'claude-haiku-5-5', max_tokens: 64, stream: true, messages: [{ role: 'user', content: 'x' }] }, F.anthropic.thinkingStream(), null],
  ['anthropic stream error event', '/v1/messages', '', { model: 'claude-haiku-5-5', max_tokens: 64, stream: true, messages: [] }, F.anthropic.errorStream(), null],
  ['anthropic openai-compatible chat', '/anthropic/v1/chat/completions', '', { model: 'claude-haiku-5-5', max_tokens: 64, stream: true, stream_options: { include_usage: true }, messages: [{ role: 'user', content: 'x' }] }, F.chat.stream(), F.chat.completion],
  ['openai chat', '/openai/v1/chat/completions', '', { model: 'gpt-test-mini', seed: 9007199254740991, temperature: 0.5, stream: true, messages: [{ role: 'user', content: 'x' }] }, F.chat.stream(), F.chat.completion],
  ['openai responses', '/openai/v1/responses', '', { model: 'gpt-test-mini', input: 'x', stream: true }, F.responses.stream(), F.responses.response],
  ['google generateContent (path model, key in query dropped)', '/google/v1beta/models/gemini-test-flash:streamGenerateContent', '?alt=sse&key=never-committed', { contents: [{ role: 'user', parts: [{ text: 'x' }] }], generationConfig: { maxOutputTokens: 64 } }, F.google.stream(), F.google.response],
  ['xai responses', '/xai/v1/responses', '', { model: 'grok-test', input: 'x', stream: true }, F.responses.stream(), F.responses.response],
  ['openrouter chat (routed provider)', '/openrouter/v1/chat/completions', '', { model: 'mock/model-a', stream: true, messages: [{ role: 'user', content: 'x' }] }, F.chat.stream({ provider: 'MockProvider', model: 'mock/model-a' }), { ...F.chat.completion, provider: 'MockProvider', model: 'mock/model-a' }],
];
const vectors = {
  about: 'Apostille CONTRACT §4 canonicalisation vectors (gateway). request_commit = sha256("APOSTILLE-REQ-1" || salt || JCS(request_envelope)); response_commit = sha256("APOSTILLE-RESP-1" || salt || JCS(response_envelope)). Streams are assembled into the non-streaming shape; a buffered answer of the same content gives the same response commit.',
  salt: salt.toString('hex'),
  cases: cases.map(([label, p, q, body, stream, full]) => {
    const route = resolve('POST', p);
    const query = Object.fromEntries(new URLSearchParams(q));
    const model = canon.modelRequested(route, body);
    const reqEnv = canon.requestEnvelope({ provider: route.provider, endpoint: route.endpoint, model, headers: H, query, body: parseStrict(JSON.stringify(body)) });
    const a = canon.assembler(route.endpoint);
    const sp = new SseParser(e => a.event(e)); sp.push(Buffer.from(stream)); sp.end();
    const resEnv = canon.responseEnvelopeStream(200, a.finish());
    const ex = canon.extract(route.endpoint, route.provider, resEnv.body);
    const c = {
      label, path: p, query: q, provider: route.provider, provider_id: route.providerId, endpoint: route.endpoint, endpoint_id: route.endpointId,
      request_headers: H, request_body: body, model_requested: model, request_envelope_jcs: jcs(reqEnv), request_commit: canon.requestCommit(salt, reqEnv).toString('hex'),
      stream_sse: stream, response_envelope_jcs: jcs(resEnv), response_commit: canon.responseCommit(salt, resEnv).toString('hex'),
      model_reported: ex.modelReported, usage_in: ex.usageIn, usage_out: ex.usageOut,
    };
    if (full) {
      const buf = canon.responseEnvelopeBuffered(200, Buffer.from(JSON.stringify(full)));
      c.buffered_body = full;
      c.buffered_response_commit = canon.responseCommit(salt, buf).toString('hex');
    }
    return c;
  }),
  non_json: { status: 502, bytes_b64: Buffer.from('<html>bad gateway</html>').toString('base64'), response_envelope_jcs: jcs(canon.responseEnvelopeBuffered(502, Buffer.from('<html>bad gateway</html>'))), response_commit: canon.responseCommit(salt, canon.responseEnvelopeBuffered(502, Buffer.from('<html>bad gateway</html>'))).toString('hex') },
  refused: ['{"a":1,"a":2}', '{"seed":9007199254740993}', '{"x":12345678901234567890e0}', '{"x":1e30}', '"\\ud800"', '{"__proto__":1}', '﻿{}'],
};
const text = JSON.stringify(vectors, null, 1) + '\n';
if (process.argv.includes('--check')) {
  if (fs.readFileSync(out, 'utf8') !== text) { console.error('canon vectors differ from test/vectors/canon.json'); process.exit(1); }
  console.log('canon vectors: match');
} else { fs.mkdirSync(path.dirname(out), { recursive: true }); fs.writeFileSync(out, text); console.log('wrote', out, vectors.cases.length, 'cases'); }
