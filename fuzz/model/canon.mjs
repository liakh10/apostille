// Reference canonicalisation for the fuzz suites, written from SPEC §4 ("JCS of the request body minus auth headers and transport
// fields; the response assembled from the stream into the provider's non-streaming shape, then JCS") and RFC 8785, not from gateway
// code. It is strict where JCS leaves room for two requests with one commit: duplicate keys, invalid UTF-8, lone surrogates and
// integers beyond 2^53 are refused, never normalised. Until CONTRACT §4 lands, the transport-field list and the assembled shapes
// below are the model's reading (OPEN(15), OPEN(16)); the gateway's canonicaliser is plugged in through fuzz/lib/target.mjs.
import { sha256 } from '../lib/rng.mjs';

export class CanonError extends Error {}

/* ------------------------------------------------------------------ strict JSON parse (bytes → value) */
export function parseStrict(input) {
  const buf = Buffer.isBuffer(input) ? input : Buffer.from(input, 'utf8');
  let text;
  try { text = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(buf); } catch { throw new CanonError('invalid UTF-8'); }
  if (text.charCodeAt(0) === 0xfeff) throw new CanonError('BOM');
  let i = 0;
  const ws = () => { while (i < text.length && ' \t\n\r'.includes(text[i])) i++; };
  const fail = m => { throw new CanonError(`${m} at ${i}`); };
  function str() {
    if (text[i] !== '"') fail('expected string');
    i++; let out = '';
    for (;;) {
      if (i >= text.length) fail('unterminated string');
      const c = text[i++];
      if (c === '"') break;
      if (c === '\\') {
        const e = text[i++];
        if (e === 'u') { const h = text.slice(i, i + 4); if (!/^[0-9a-fA-F]{4}$/.test(h)) fail('bad \\u'); out += String.fromCharCode(parseInt(h, 16)); i += 4; }
        else if ('"\\/bfnrt'.includes(e)) out += { '"': '"', '\\': '\\', '/': '/', b: '\b', f: '\f', n: '\n', r: '\r', t: '\t' }[e];
        else fail('bad escape');
      } else if (c.charCodeAt(0) < 0x20) fail('control char in string');
      else out += c;
    }
    if (/[\ud800-\udbff](?![\udc00-\udfff])|(?<![\ud800-\udbff])[\udc00-\udfff]/.test(out)) fail('lone surrogate');
    return out;
  }
  function num() {
    const m = /^-?(0|[1-9]\d*)(\.\d+)?([eE][+-]?\d+)?/.exec(text.slice(i));
    if (!m) fail('bad number');
    i += m[0].length;
    const v = Number(m[0]);
    if (!Number.isFinite(v)) fail('number overflow');
    // AP-23: any integral value beyond 2^53 − 1, in any notation (1e21, 9007199254740993.0), is refused: int64 readers differ
    if (Number.isInteger(v) && Math.abs(v) > Number.MAX_SAFE_INTEGER) fail('integral number beyond 2^53 - 1');
    return v;
  }
  function val(depth) {
    if (depth > 128) fail('too deep');
    ws();
    const c = text[i];
    if (c === '{') {
      i++; const o = Object.create(null); const seen = new Set(); ws();
      if (text[i] === '}') { i++; return o; }
      for (;;) {
        ws(); const k = str(); if (seen.has(k)) fail(`duplicate key ${JSON.stringify(k)}`); seen.add(k);
        ws(); if (text[i++] !== ':') fail('expected :');
        o[k] = val(depth + 1); ws();
        if (text[i] === ',') { i++; continue; }
        if (text[i] === '}') { i++; return o; }
        fail('expected , or }');
      }
    }
    if (c === '[') {
      i++; const a = []; ws();
      if (text[i] === ']') { i++; return a; }
      for (;;) { a.push(val(depth + 1)); ws(); if (text[i] === ',') { i++; continue; } if (text[i] === ']') { i++; return a; } fail('expected , or ]'); }
    }
    if (c === '"') return str();
    if (text.startsWith('true', i)) { i += 4; return true; }
    if (text.startsWith('false', i)) { i += 5; return false; }
    if (text.startsWith('null', i)) { i += 4; return null; }
    return num();
  }
  const v = val(0); ws();
  if (i !== text.length) fail('trailing data');
  return v;
}

/* ------------------------------------------------------------------ RFC 8785 serialisation */
const esc = s => '"' + s.replace(/[\\"\u0000-\u001f]/g, c => ({ '\\': '\\\\', '"': '\\"', '\b': '\\b', '\f': '\\f', '\n': '\\n', '\r': '\\r', '\t': '\\t' }[c] || '\\u' + c.charCodeAt(0).toString(16).padStart(4, '0'))) + '"';
export function jcs(v) {
  if (v === null) return 'null';
  if (typeof v === 'boolean') return v ? 'true' : 'false';
  if (typeof v === 'number') { if (!Number.isFinite(v)) throw new CanonError('non-finite'); return Object.is(v, -0) ? '0' : String(v); }
  if (typeof v === 'string') return esc(v);
  if (Array.isArray(v)) return '[' + v.map(jcs).join(',') + ']';
  // keys sorted by UTF-16 code units (JS default string compare)
  const keys = Object.keys(v).sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
  return '{' + keys.map(k => esc(k) + ':' + jcs(v[k])).join(',') + '}';
}

/* ------------------------------------------------------------------ requests */
// OPEN(15): fields that only choose the transport, dropped before JCS so a streamed and a plain call of one request share a commit
export const TRANSPORT_FIELDS = { anthropic: ['stream'], openai: ['stream', 'stream_options'] };
export function canonicalRequest(provider, body) {
  const v = parseStrict(body);
  if (v === null || typeof v !== 'object' || Array.isArray(v)) throw new CanonError('request body is not an object');
  for (const f of TRANSPORT_FIELDS[provider] || []) delete v[f];
  return Buffer.from(jcs(v), 'utf8');
}
export const commit = (salt, canonical) => sha256(salt, canonical);

/* ------------------------------------------------------------------ SSE (WHATWG event-stream), incremental over byte chunks */
export function sseParser() {
  const dec = new TextDecoder('utf-8', { fatal: true });
  let buf = '', data = [], event = '', pendingCR = false;
  const events = [];
  function line(l) {
    if (l === '') { if (data.length) events.push({ event: event || 'message', data: data.join('\n') }); data = []; event = ''; return; }
    if (l[0] === ':') return;
    const k = l.indexOf(':'); const f = k < 0 ? l : l.slice(0, k); let v = k < 0 ? '' : l.slice(k + 1); if (v[0] === ' ') v = v.slice(1);
    if (f === 'data') data.push(v); else if (f === 'event') event = v;
  }
  function feedText(t) {
    for (const ch of t) {
      if (pendingCR) { pendingCR = false; if (ch === '\n') continue; }
      if (ch === '\r') { line(buf); buf = ''; pendingCR = true; }
      else if (ch === '\n') { line(buf); buf = ''; }
      else buf += ch;
    }
  }
  return {
    push(chunk) { try { feedText(dec.decode(chunk, { stream: true })); } catch { throw new CanonError('invalid UTF-8 in stream'); } },
    end() { try { feedText(dec.decode()); } catch { throw new CanonError('invalid UTF-8 in stream'); } if (buf) { line(buf); buf = ''; } return events; },
  };
}

/* ------------------------------------------------------------------ stream → non-streaming shape (OPEN(16)) */
export function assembleAnthropic(events) {
  let msg = null; const blocks = []; const partial = [];
  for (const ev of events) {
    if (ev.data === '') continue;
    const d = JSON.parse(ev.data);
    switch (d.type) {
      case 'message_start': msg = structuredClone(d.message); msg.content = []; break;
      case 'content_block_start': blocks[d.index] = structuredClone(d.content_block); partial[d.index] = ''; break;
      case 'content_block_delta': {
        const b = blocks[d.index], x = d.delta;
        if (x.type === 'text_delta') b.text = (b.text || '') + x.text;
        else if (x.type === 'input_json_delta') partial[d.index] += x.partial_json;
        else if (x.type === 'thinking_delta') b.thinking = (b.thinking || '') + x.thinking;
        else if (x.type === 'signature_delta') b.signature = (b.signature || '') + x.signature;
        break;
      }
      case 'content_block_stop': if (blocks[d.index]?.type === 'tool_use') blocks[d.index].input = partial[d.index] ? JSON.parse(partial[d.index]) : {}; break;
      case 'message_delta': Object.assign(msg, d.delta); msg.usage = { ...(msg.usage || {}), ...(d.usage || {}) }; break;
      case 'message_stop': case 'ping': break;
      case 'error': throw new CanonError('stream error event');
      default: break;
    }
  }
  if (!msg) throw new CanonError('no message_start');
  msg.content = blocks.filter(Boolean);
  return msg;
}
export function assembleOpenAI(events) {
  let out = null; const choices = [];
  for (const ev of events) {
    if (ev.data === '[DONE]' || ev.data === '') continue;
    const d = JSON.parse(ev.data);
    if (!out) out = { id: d.id, object: 'chat.completion', created: d.created, model: d.model };
    if (d.system_fingerprint !== undefined) out.system_fingerprint = d.system_fingerprint;
    if (d.usage) out.usage = d.usage;
    for (const c of d.choices || []) {
      const ch = choices[c.index] ||= { index: c.index, message: { role: 'assistant', content: null }, finish_reason: null, logprobs: null };
      const x = c.delta || {};
      if (x.role) ch.message.role = x.role;
      if (typeof x.content === 'string') ch.message.content = (ch.message.content || '') + x.content;
      if (typeof x.refusal === 'string') ch.message.refusal = (ch.message.refusal || '') + x.refusal;
      for (const tc of x.tool_calls || []) {
        const arr = ch.message.tool_calls ||= [];
        const t = arr[tc.index] ||= { id: '', type: 'function', function: { name: '', arguments: '' } };
        if (tc.id) t.id = tc.id; if (tc.type) t.type = tc.type;
        if (tc.function?.name) t.function.name += tc.function.name;
        if (tc.function?.arguments) t.function.arguments += tc.function.arguments;
      }
      if (c.finish_reason) ch.finish_reason = c.finish_reason;
    }
  }
  if (!out) throw new CanonError('empty stream');
  out.choices = choices.filter(Boolean);
  return out;
}
export function canonicalStream(provider, chunks) {
  const p = sseParser(); for (const c of chunks) p.push(c);
  const ev = p.end();
  return Buffer.from(jcs(provider === 'anthropic' ? assembleAnthropic(ev) : assembleOpenAI(ev)), 'utf8');
}
export function canonicalResponse(provider, body) { return Buffer.from(jcs(parseStrict(body)), 'utf8'); }
