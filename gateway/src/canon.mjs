// Canonicalisation (CONTRACT §4). What the receipt commits to (domain-separated, audit AP-09):
//   request_commit  = sha256("APOSTILLE-REQ-1"  || salt[32] || JCS(RequestEnvelope))
//   response_commit = sha256("APOSTILLE-RESP-1" || salt[32] || JCS(ResponseEnvelope))
// RequestEnvelope  = { v: 1, provider, endpoint, model, headers: {semantic headers}, query: {every query parameter but `key`}, body }
//                    where body is the strictly parsed request JSON minus the transport fields of the endpoint.
// ResponseEnvelope = { v: 1, status, body | body_b64, error?, incomplete? }
//                    body: the strictly parsed response JSON; for a stream, the events assembled into the endpoint's non-streaming
//                    shape by the rules below; body_b64 when the upstream answered something that is not strict JSON.
// Anyone holding the salt and the exchange recomputes both commits with the SDK (same rules, same vectors).
import { parseStrict, jcsBytes } from './json.mjs';
import { PROVIDERS, TRANSPORT_FIELDS, QUERY_DROP } from './providers.mjs';
import { sha256, TAG_REQ, TAG_RESP } from './receipt.mjs';

export const CANON_VERSION = 1;

export class QueryError extends Error { constructor(m) { super(m); this.code = 'query'; } }
/**
 * The query as committed (audit A2-15): the raw query string the upstream receives, decoded once (URLSearchParams), every parameter
 * except the credential `key`; a repeated parameter is refused (it would collapse to one value). A parsed object is refused: the
 * caller must pass what goes on the wire.
 */
export function canonicalQuery(query = '') {
  if (query !== null && typeof query === 'object' && !(query instanceof URLSearchParams)) {
    if (Object.keys(query).length) throw new TypeError('requestEnvelope: query must be the raw query string (url.search)');
    query = ''; // an empty object carries no parameter to collapse
  }
  const sp = query instanceof URLSearchParams ? query : new URLSearchParams(query || '');
  const q = {};
  for (const [k, v] of sp) {
    if (QUERY_DROP.has(k)) continue;
    if (Object.prototype.hasOwnProperty.call(q, k)) throw new QueryError(`repeated query parameter ${JSON.stringify(k.slice(0, 40))}`);
    if (k === '__proto__') throw new QueryError('query parameter __proto__');
    q[k] = v;
  }
  return q;
}

export function requestEnvelope({ provider, endpoint, model, headers = {}, query = '', body }) {
  const sem = {};
  for (const h of PROVIDERS[provider].semanticHeaders) {
    const v = headers[h];
    if (v !== undefined) sem[h] = Array.isArray(v) ? v.join(', ') : String(v);
  }
  const q = canonicalQuery(query);
  const b = { ...body };
  for (const f of TRANSPORT_FIELDS[endpoint]) delete b[f];
  return { v: CANON_VERSION, provider, endpoint, model, headers: sem, query: q, body: b };
}

/** The model string the caller asked for: the body's `model`, or the path model for Google's native API. */
export function modelRequested(route, body) {
  if (route.pathModel) return route.pathModel;
  return typeof body?.model === 'string' ? body.model : '';
}
export function wantsStream(route, body) {
  if (route.endpoint === 'google.generateContent') return !!route.pathStream;
  return body?.stream === true;
}

const salt32 = s => { const b = Buffer.from(s); if (b.length !== 32) throw Error('salt must be 32 bytes'); return b; };
export const requestCommit = (salt, envelope) => sha256(TAG_REQ, salt32(salt), jcsBytes(envelope));
export const responseCommit = (salt, envelope) => sha256(TAG_RESP, salt32(salt), jcsBytes(envelope));

/** ResponseEnvelope for a buffered (non-streaming) answer. */
export function responseEnvelopeBuffered(status, bytes) {
  try { return { v: CANON_VERSION, status, body: parseStrict(bytes) }; }
  catch { return { v: CANON_VERSION, status, body_b64: Buffer.from(bytes).toString('base64') }; }
}

const clone = v => (v === undefined ? v : structuredClone(v));
// Upstream indexes (content blocks, choices, tool calls, candidates) must be integers in [0, MAX_INDEX) (audit AP-22): anything else
// is dropped and the answer is marked incomplete, so no index can reach an object prototype or allocate a huge array.
export const MAX_INDEX = 4096;
const okIndex = i => Number.isInteger(i) && i >= 0 && i < MAX_INDEX;
const isObj = v => v !== null && typeof v === 'object' && !Array.isArray(v);
function parseData(data) { try { return parseStrict(data); } catch { return undefined; } }

// Generic delta merge for fields the rules below do not name: strings concatenate, arrays append, objects merge, scalars replace.
function mergeDelta(target, delta, skip = []) {
  for (const [k, v] of Object.entries(delta)) {
    if (skip.includes(k) || v === null || v === undefined) continue;
    const cur = target[k];
    if (typeof v === 'string' && (typeof cur === 'string' || cur == null)) target[k] = (cur ?? '') + v;
    else if (Array.isArray(v) && (Array.isArray(cur) || cur == null)) target[k] = (cur ?? []).concat(clone(v));
    else if (isObj(v) && (isObj(cur) || cur == null)) { target[k] = cur ?? {}; mergeDelta(target[k], v); }
    else target[k] = clone(v);
  }
}

/** Assembles Anthropic Messages stream events into a Message. */
class AnthropicAssembler {
  constructor() { this.msg = null; this.blocks = new Map(); this.json = new Map(); this.done = false; this.error = undefined; this.bad = false; }
  event({ event, data }) {
    const d = parseData(data);
    if (!isObj(d)) return;
    const type = d.type || event;
    if (type === 'message_start' && isObj(d.message)) {
      this.msg = clone(d.message);
      const c = Array.isArray(this.msg.content) ? this.msg.content : [];
      c.slice(0, MAX_INDEX).forEach((b, i) => this.blocks.set(i, b));
      delete this.msg.content;
    } else if (!this.msg) { if (type === 'error') this.error = d; }
    else if ((type === 'content_block_start' || type === 'content_block_delta' || type === 'content_block_stop') && !okIndex(d.index)) this.bad = true;
    else if (type === 'content_block_start') this.blocks.set(d.index, isObj(d.content_block) ? clone(d.content_block) : {});
    else if (type === 'content_block_delta' && isObj(d.delta)) {
      let b = this.blocks.get(d.index);
      if (!b) { b = {}; this.blocks.set(d.index, b); }
      const x = d.delta;
      if (x.type === 'input_json_delta') this.json.set(d.index, (this.json.get(d.index) ?? '') + (x.partial_json ?? ''));
      else if (x.type === 'citations_delta') (b.citations ??= []).push(clone(x.citation));
      else mergeDelta(b, x, ['type']); // text_delta → text, thinking_delta → thinking, signature_delta → signature, others alike
    } else if (type === 'content_block_stop') this.closeBlock(d.index);
    else if (type === 'message_delta') {
      if (isObj(d.delta)) for (const [k, v] of Object.entries(d.delta)) this.msg[k] = clone(v);
      if (isObj(d.usage)) this.msg.usage = { ...(this.msg.usage || {}), ...clone(d.usage) };
    } else if (type === 'message_stop') this.done = true;
    else if (type === 'error') this.error = d;
  }
  closeBlock(i) {
    if (!this.json.has(i)) return;
    const raw = this.json.get(i);
    this.json.delete(i);
    const b = this.blocks.get(i);
    if (raw === '' || !b) return; // the start block already carries input {}
    try { b.input = parseStrict(raw); } catch { b.input_json = raw; } // invalid or truncated tool JSON is kept verbatim
  }
  finish() {
    if (this.msg) for (const i of [...this.json.keys()]) this.closeBlock(i);
    if (this.msg) {
      const n = this.blocks.size ? Math.max(...this.blocks.keys()) + 1 : 0;
      this.msg.content = Array.from({ length: n }, (_, i) => this.blocks.get(i) ?? null);
    }
    return { body: this.msg, error: this.error, incomplete: !this.done || this.bad };
  }
}

/** Assembles OpenAI-style chat.completion.chunk events (OpenAI, xAI, Google's and Anthropic's compatible paths, OpenRouter). */
class ChatAssembler {
  constructor() { this.top = {}; this.choices = new Map(); this.usage = undefined; this.done = false; this.error = undefined; this.any = false; this.bad = false; }
  event({ data }) {
    if (data === '[DONE]') { this.done = true; return; }
    const d = parseData(data);
    if (!isObj(d)) return;
    if (d.error !== undefined && d.choices === undefined) { this.error = d; return; }
    this.any = true;
    for (const [k, v] of Object.entries(d)) {
      if (k === 'choices' || k === 'object' || k === 'usage' || v === null) continue;
      this.top[k] = clone(v);
    }
    if (d.usage != null) this.usage = clone(d.usage);
    for (const c of Array.isArray(d.choices) ? d.choices : []) {
      const idx = c.index === undefined ? 0 : c.index;
      if (!okIndex(idx) || !isObj(c)) { this.bad = true; continue; }
      let ch = this.choices.get(idx);
      if (!ch) { ch = { index: idx, message: { role: 'assistant', content: null }, calls: new Map(), finish_reason: null, logprobs: null, extra: {} }; this.choices.set(idx, ch); }
      const delta = isObj(c.delta) ? c.delta : {};
      for (const [k, v] of Object.entries(delta)) {
        if (v === null || v === undefined) continue;
        if (k === 'role') ch.message.role = v;
        else if (k === 'tool_calls' && Array.isArray(v)) {
          for (const tc of v) {
            if (!isObj(tc)) { this.bad = true; continue; }
            const ti = tc.index === undefined ? ch.calls.size : tc.index;
            if (!okIndex(ti)) { this.bad = true; continue; }
            let call = ch.calls.get(ti);
            if (!call) { call = { id: undefined, type: 'function', function: { name: '', arguments: '' } }; ch.calls.set(ti, call); }
            if (tc.id != null) call.id = tc.id;
            if (tc.type != null) call.type = tc.type;
            if (isObj(tc.function)) {
              if (typeof tc.function.name === 'string') call.function.name += tc.function.name;
              if (typeof tc.function.arguments === 'string') call.function.arguments += tc.function.arguments;
            }
            for (const [kk, vv] of Object.entries(tc)) if (!['index', 'id', 'type', 'function'].includes(kk) && vv != null) call[kk] = clone(vv);
          }
        } else mergeDelta(ch.message, { [k]: v }); // content, refusal, reasoning, reasoning_content, annotations, audio ...
      }
      if (c.finish_reason != null) ch.finish_reason = c.finish_reason;
      if (isObj(c.logprobs)) {
        ch.logprobs ??= {};
        for (const [k, v] of Object.entries(c.logprobs)) {
          if (Array.isArray(v)) ch.logprobs[k] = (ch.logprobs[k] ?? []).concat(clone(v));
          else if (v !== null) ch.logprobs[k] = clone(v);
        }
      }
      for (const [k, v] of Object.entries(c)) if (!['index', 'delta', 'finish_reason', 'logprobs'].includes(k) && v != null) ch.extra[k] = clone(v);
    }
  }
  finish() {
    if (!this.any) return { body: null, error: this.error, incomplete: !this.done };
    const choices = [...this.choices.values()].sort((a, b) => a.index - b.index).map(ch => {
      const message = ch.message;
      if (ch.calls.size) message.tool_calls = [...ch.calls.entries()].sort((a, b) => a[0] - b[0]).map(([, c]) => c);
      return { ...ch.extra, index: ch.index, message, finish_reason: ch.finish_reason, logprobs: ch.logprobs };
    });
    const body = { ...this.top, object: 'chat.completion', choices };
    if (this.usage !== undefined) body.usage = this.usage;
    return { body, error: this.error, incomplete: this.bad || (!this.done && !choices.some(c => c.finish_reason != null)) };
  }
}

/** OpenAI Responses streams end with response.completed / .incomplete / .failed carrying the whole response object. */
class ResponsesAssembler {
  constructor() { this.resp = null; this.terminal = false; this.error = undefined; }
  event({ event, data }) {
    const d = parseData(data);
    if (!isObj(d)) return;
    const type = d.type || event;
    if (isObj(d.response)) {
      this.resp = clone(d.response);
      this.terminal = type === 'response.completed' || type === 'response.incomplete' || type === 'response.failed';
    } else if (type === 'error') this.error = d;
  }
  finish() { return { body: this.resp, error: this.error, incomplete: !this.terminal }; }
}

/** Google streamGenerateContent: GenerateContentResponse chunks; parts append per candidate, adjacent plain text parts merge. */
class GoogleAssembler {
  constructor() { this.top = {}; this.cands = new Map(); this.error = undefined; this.any = false; this.finished = false; this.bad = false; }
  event({ data }) { const d = parseData(data); if (isObj(d)) this.chunk(d); }
  chunk(d) {
    if (d.error !== undefined && d.candidates === undefined) { this.error = d; return; }
    this.any = true;
    for (const [k, v] of Object.entries(d)) if (k !== 'candidates' && v != null) this.top[k] = clone(v);
    for (const c of Array.isArray(d.candidates) ? d.candidates : []) {
      const idx = c?.index === undefined ? 0 : c.index;
      if (!okIndex(idx) || !isObj(c)) { this.bad = true; continue; }
      let cand = this.cands.get(idx);
      if (!cand) { cand = { fields: {}, role: undefined, parts: [], hasIndex: false }; this.cands.set(idx, cand); }
      if (Number.isInteger(c.index)) cand.hasIndex = true;
      for (const [k, v] of Object.entries(c)) {
        if (k === 'index' || v == null) continue;
        if (k === 'content' && isObj(v)) {
          if (v.role !== undefined) cand.role = v.role;
          if (Array.isArray(v.parts)) for (const p of v.parts) cand.parts.push(clone(p));
          for (const [kk, vv] of Object.entries(v)) if (kk !== 'role' && kk !== 'parts' && vv != null) cand.fields['content.' + kk] = clone(vv);
        } else cand.fields[k] = clone(v);
        if (k === 'finishReason') this.finished = true;
      }
    }
  }
  finish() {
    if (!this.any) return { body: null, error: this.error, incomplete: true };
    const candidates = [...this.cands.entries()].sort((a, b) => a[0] - b[0]).map(([idx, c]) => {
      const parts = [];
      for (const p of c.parts) {
        const prev = parts[parts.length - 1];
        if (prev && plainText(prev) && plainText(p) && !!prev.thought === !!p.thought) prev.text += p.text;
        else parts.push(p);
      }
      const content = { parts };
      if (c.role !== undefined) content.role = c.role;
      const out = {};
      for (const [k, v] of Object.entries(c.fields)) if (k.startsWith('content.')) content[k.slice(8)] = v; else out[k] = v;
      out.content = content;
      if (c.hasIndex) out.index = idx;
      return out;
    });
    return { body: { ...this.top, candidates }, error: this.error, incomplete: !this.finished || this.bad };
  }
}
const plainText = p => isObj(p) && typeof p.text === 'string' && Object.keys(p).every(k => k === 'text' || k === 'thought');

export function assembler(endpoint) {
  switch (endpoint) {
    case 'anthropic.messages': return new AnthropicAssembler();
    case 'chat.completions': return new ChatAssembler();
    case 'responses': return new ResponsesAssembler();
    case 'google.generateContent': return new GoogleAssembler();
    default: throw Error('no assembler for ' + endpoint);
  }
}

/** ResponseEnvelope for a stream. `assembled` is the result of assembler.finish(). */
export function responseEnvelopeStream(status, assembled) {
  const env = { v: CANON_VERSION, status, body: assembled.body ?? null };
  if (assembled.error !== undefined) env.error = assembled.error;
  if (assembled.incomplete) env.incomplete = true;
  return env;
}

const u32 = n => (Number.isFinite(n) && n > 0 ? Math.min(Math.floor(n), 0xffffffff) : 0);

/** Fields the receipt reads from the committed response body. */
export function extract(endpoint, provider, body) {
  const out = { usageIn: 0, usageOut: 0, modelReported: '', bodyId: '' };
  if (!isObj(body)) return out;
  if (endpoint === 'anthropic.messages') {
    const u = body.usage || {};
    out.usageIn = u32((u.input_tokens || 0) + (u.cache_creation_input_tokens || 0) + (u.cache_read_input_tokens || 0));
    out.usageOut = u32(u.output_tokens);
    out.modelReported = str(body.model);
    out.bodyId = str(body.id);
  } else if (endpoint === 'chat.completions') {
    const u = body.usage || {};
    out.usageIn = u32(u.prompt_tokens);
    out.usageOut = u32(u.completion_tokens);
    out.modelReported = str(body.model);
    if (provider === 'openrouter' && typeof body.provider === 'string') out.modelReported = `${str(body.model)}@${body.provider}`;
    out.bodyId = str(body.id);
  } else if (endpoint === 'responses') {
    const u = body.usage || {};
    out.usageIn = u32(u.input_tokens);
    out.usageOut = u32(u.output_tokens);
    out.modelReported = str(body.model);
    out.bodyId = str(body.id);
  } else if (endpoint === 'google.generateContent') {
    const u = body.usageMetadata || {};
    out.usageIn = u32((u.promptTokenCount || 0) + (u.toolUsePromptTokenCount || 0));
    out.usageOut = u32((u.candidatesTokenCount || 0) + (u.thoughtsTokenCount || 0));
    out.modelReported = str(body.modelVersion);
    out.bodyId = str(body.responseId);
  }
  return out;
}
const str = v => (typeof v === 'string' ? v : '');

/** provider_request_id_hash: sha256 of the provider's request id (its header first, else the response id), zero when absent. */
export function requestIdHash(provider, headers, bodyId) {
  for (const h of PROVIDERS[provider].requestIdHeaders) {
    const v = headers[h];
    if (typeof v === 'string' && v) return { id: v, hash: sha256(Buffer.from(v, 'utf8')) };
  }
  if (bodyId) return { id: bodyId, hash: sha256(Buffer.from(bodyId, 'utf8')) };
  return { id: '', hash: Buffer.alloc(32) };
}
