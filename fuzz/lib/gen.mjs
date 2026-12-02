// Generators shared by the suites: receipts with edge values, unicode strings cut at byte limits, JSON values, provider streams.
import { sha256 } from './rng.mjs';

export const MODELS = ['claude-haiku-5-5', 'claude-sonnet-5', 'claude-opus-5-5', 'gpt-5.1-mini', 'gpt-5.1', 'o5-mini', 'gemini-3-flash',
  'gemini-3-pro-preview', 'grok-4.3', 'grok-4.3-mini', 'anthropic/claude-haiku-5-5', 'openai/gpt-5.1-mini', 'meta-llama/llama-5-70b-instruct'];
// code points that stress UTF-8 and UTF-16: ASCII, 2-byte, 3-byte (CJK), 4-byte (emoji, surrogate pairs), combining marks, RTL, NUL,
// the BOM and U+2028/9 (line separators that JSON allows raw)
const POOLS = [[0x20, 0x7e], [0x00, 0x1f], [0xa0, 0x7ff], [0x4e00, 0x9fff], [0x1f300, 0x1faff], [0x300, 0x36f], [0x5d0, 0x5ea], [0xfeff, 0xfeff], [0x2028, 0x2029], [0x10000, 0x10ffff]];
export function codePoint(R) { const [a, b] = R.pick(POOLS); let c = R.range(a, b); if (c >= 0xd800 && c <= 0xdfff) c = 0x41; return c; }
export function ustr(R, maxBytes, { noControl = false } = {}) {
  let s = '', bytes = 0;
  const target = R.bool(0.15) ? maxBytes : R.int(maxBytes + 1);
  for (let tries = 0; tries < 200 && bytes < target; tries++) {
    let c = codePoint(R); if (noControl && c < 0x20) c = 0x41;
    const ch = String.fromCodePoint(c), n = Buffer.byteLength(ch);
    if (bytes + n > maxBytes) continue;
    s += ch; bytes += n;
  }
  return s;
}
export function modelName(R) {
  const k = R.int(10);
  if (k < 5) return R.pick(MODELS);
  if (k < 7) return ustr(R, 64);
  if (k < 8) return '';
  if (k < 9) return 'x'.repeat(64);
  return 'é'.repeat(32); // 64 bytes of 2-byte chars
}
const ZERO32 = Buffer.alloc(32);
export function receipt(R, o = {}) {
  const grade = R.pick([0, 0, 1, 1, 2]);
  return {
    version: 1, notary: o.notary || R.bytes(32), batch_seq: o.seq ?? R.edgeU64(), leaf_index: o.index ?? R.edgeU32(),
    provider_id: R.pick([1, 2, 3, 4, 5, 0, 0xffff]), endpoint_id: R.bool(0.8) ? R.int(8) : R.int(0x10000),
    model_requested: modelName(R), model_reported: modelName(R),
    request_commit: R.bytes(32), response_commit: R.bytes(32), usage_in: R.edgeU32(), usage_out: R.edgeU32(),
    provider_request_id_hash: R.bytes(32), tls_spki_hash: R.bytes(32), after_blockhash: R.bytes(32),
    after_slot: o.afterSlot ?? R.edgeU64(), t_start_ms: R.edgeU64(), t_end_ms: R.edgeU64(),
    tab: R.bool(0.2) ? ZERO32 : R.bytes(32), flags: R.int(8) | (grade << 3) | (R.bool(0.1) ? 32 : 0) | (R.bool(0.1) ? 64 : 0) | (R.bool(0.1) ? 128 : 0),
  };
}
export const leafLike = R => sha256(R.bytes(16));

/* ------------------------------------------------------------------ JSON values and text renderings */
export function jsonValue(R, depth = 0) {
  const k = depth > 3 ? R.int(4) : R.int(7);
  switch (k) {
    case 0: return null;
    case 1: return R.bool();
    case 2: return R.pick([0, 1, -1, 0.5, 1.5e-300, 1e-7, 123456789, -0.25, 2 ** 53 - 1, 3.141592653589793, 100, 0.1, 1.25e-5]);
    case 3: return ustr(R, 24);
    case 4: return Array.from({ length: R.int(4) }, () => jsonValue(R, depth + 1));
    default: { const o = {}; const n = R.int(5); for (let i = 0; i < n; i++) o[R.bool(0.3) ? ustr(R, 8) : R.pick(['model', 'max_tokens', 'messages', 'role', 'content', 'text', 'type', 'temperature', 'tools', 'a', 'b', 'é', 'Z', '_', '10', '9'])] = jsonValue(R, depth + 1); return o; }
  }
}
/** a random but equivalent JSON text of v: key order, whitespace, \u escapes, \/ and number spellings vary */
export function render(R, v) {
  const sp = () => R.bool(0.3) ? R.pick([' ', '\n', '\t', '\r\n', '  ']) : '';
  if (v === null) return 'null';
  if (typeof v === 'boolean') return String(v);
  if (typeof v === 'number') {
    if (Number.isInteger(v) && v !== 0 && Math.abs(v) < 1e15 && R.bool(0.3)) return R.pick([`${v}.0`, `${v}e0`, `${v}0e-1`, `${v}.000`]);
    if (v === 0.5 && R.bool(0.5)) return '5e-1';
    return Object.is(v, -0) ? '-0' : String(v);
  }
  if (typeof v === 'string') {
    let out = '"';
    for (const ch of v) {
      const c = ch.codePointAt(0);
      if (ch === '"') out += '\\"'; else if (ch === '\\') out += '\\\\';
      else if (c < 0x20) out += R.bool(0.5) ? '\\u' + c.toString(16).padStart(4, R.bool() ? '0' : '0') : ({ 8: '\\b', 9: '\\t', 10: '\\n', 12: '\\f', 13: '\\r' }[c] || '\\u' + c.toString(16).padStart(4, '0'));
      else if (ch === '/' && R.bool(0.5)) out += '\\/';
      else if (R.bool(0.2)) { for (let i = 0; i < ch.length; i++) { const h = ch.charCodeAt(i).toString(16).padStart(4, '0'); out += '\\u' + (R.bool() ? h : h.toUpperCase()); } }
      else out += ch;
    }
    return out + '"';
  }
  if (Array.isArray(v)) return '[' + sp() + v.map(x => render(R, x)).join(sp() + ',' + sp()) + sp() + ']';
  const keys = R.shuffle(Object.keys(v));
  return '{' + sp() + keys.map(k => render(R, k) + sp() + ':' + sp() + render(R, v[k])).join(',' + sp()) + sp() + '}';
}

/* ------------------------------------------------------------------ provider streams (a message and its SSE rendering) */
function pieces(R, s) { const cps = [...s], out = []; let i = 0; while (i < cps.length) { const n = R.range(1, 6); out.push(cps.slice(i, i + n).join('')); i += n; } return out.length ? out : ['']; }
export function anthropicMessage(R) {
  const blocks = [];
  const nb = R.range(1, 3);
  for (let i = 0; i < nb; i++) {
    const t = R.int(4);
    if (t === 0) blocks.push({ type: 'thinking', thinking: ustr(R, 60, { noControl: true }), signature: R.bytes(12).toString('base64') });
    else if (t === 1) blocks.push({ type: 'tool_use', id: 'toolu_' + R.bytes(6).toString('hex'), name: R.pick(['get_weather', 'search', 'seal']), input: jsonValue(R, 2) ?? {} });
    else blocks.push({ type: 'text', text: ustr(R, 120) });
  }
  for (const b of blocks) if (b.type === 'tool_use' && (b.input === null || typeof b.input !== 'object' || Array.isArray(b.input))) b.input = { v: b.input };
  return {
    id: 'msg_' + R.bytes(8).toString('hex'), type: 'message', role: 'assistant', model: R.pick(MODELS), content: blocks,
    stop_reason: R.pick(['end_turn', 'max_tokens', 'tool_use', 'stop_sequence']), stop_sequence: null,
    usage: { input_tokens: R.int(5000), output_tokens: R.int(2000), cache_read_input_tokens: R.int(3) },
  };
}
export function anthropicEvents(R, msg) {
  const ev = [];
  const head = { ...msg, content: [], stop_reason: null, stop_sequence: null, usage: { ...msg.usage, output_tokens: 1 } };
  ev.push(['message_start', { type: 'message_start', message: head }]);
  msg.content.forEach((b, index) => {
    if (R.bool(0.3)) ev.push(['ping', { type: 'ping' }]);
    if (b.type === 'text') { ev.push(['content_block_start', { type: 'content_block_start', index, content_block: { type: 'text', text: '' } }]); for (const p of pieces(R, b.text)) ev.push(['content_block_delta', { type: 'content_block_delta', index, delta: { type: 'text_delta', text: p } }]); }
    else if (b.type === 'thinking') {
      ev.push(['content_block_start', { type: 'content_block_start', index, content_block: { type: 'thinking', thinking: '' } }]);
      for (const p of pieces(R, b.thinking)) ev.push(['content_block_delta', { type: 'content_block_delta', index, delta: { type: 'thinking_delta', thinking: p } }]);
      ev.push(['content_block_delta', { type: 'content_block_delta', index, delta: { type: 'signature_delta', signature: b.signature } }]);
    } else {
      ev.push(['content_block_start', { type: 'content_block_start', index, content_block: { type: 'tool_use', id: b.id, name: b.name, input: {} } }]);
      for (const p of pieces(R, JSON.stringify(b.input))) ev.push(['content_block_delta', { type: 'content_block_delta', index, delta: { type: 'input_json_delta', partial_json: p } }]);
    }
    ev.push(['content_block_stop', { type: 'content_block_stop', index }]);
  });
  ev.push(['message_delta', { type: 'message_delta', delta: { stop_reason: msg.stop_reason, stop_sequence: msg.stop_sequence }, usage: { output_tokens: msg.usage.output_tokens } }]);
  ev.push(['message_stop', { type: 'message_stop' }]);
  return ev;
}
export function openaiCompletion(R) {
  const n = R.bool(0.8) ? 1 : 2;
  const choices = [];
  for (let i = 0; i < n; i++) {
    const tools = R.bool(0.3);
    const message = { role: 'assistant', content: tools && R.bool() ? null : ustr(R, 120) };
    if (tools) message.tool_calls = Array.from({ length: R.range(1, 2) }, () => ({ id: 'call_' + R.bytes(6).toString('hex'), type: 'function', function: { name: R.pick(['get_weather', 'search']), arguments: JSON.stringify(jsonValue(R, 2)) } }));
    choices.push({ index: i, message, finish_reason: tools ? 'tool_calls' : R.pick(['stop', 'length']), logprobs: null });
  }
  return { id: 'chatcmpl-' + R.bytes(8).toString('hex'), object: 'chat.completion', created: 1_700_000_000 + R.int(1e8), model: R.pick(MODELS),
    system_fingerprint: 'fp_' + R.bytes(5).toString('hex'), choices, usage: { prompt_tokens: R.int(5000), completion_tokens: R.int(2000), total_tokens: R.int(7000) } };
}
export function openaiEvents(R, c) {
  const ev = []; const base = { id: c.id, object: 'chat.completion.chunk', created: c.created, model: c.model, system_fingerprint: c.system_fingerprint };
  for (const ch of c.choices) {
    ev.push({ ...base, choices: [{ index: ch.index, delta: { role: 'assistant', content: typeof ch.message.content === 'string' ? '' : null }, finish_reason: null }] });
    if (typeof ch.message.content === 'string') for (const p of pieces(R, ch.message.content)) ev.push({ ...base, choices: [{ index: ch.index, delta: { content: p }, finish_reason: null }] });
    (ch.message.tool_calls || []).forEach((t, k) => {
      ev.push({ ...base, choices: [{ index: ch.index, delta: { tool_calls: [{ index: k, id: t.id, type: 'function', function: { name: t.function.name, arguments: '' } }] }, finish_reason: null }] });
      for (const p of pieces(R, t.function.arguments)) ev.push({ ...base, choices: [{ index: ch.index, delta: { tool_calls: [{ index: k, function: { arguments: p } }] }, finish_reason: null }] });
    });
    ev.push({ ...base, choices: [{ index: ch.index, delta: {}, finish_reason: ch.finish_reason }] });
  }
  ev.push({ ...base, choices: [], usage: c.usage });
  return ev.map(d => ['', d]);
}
/** events → SSE bytes with random but equivalent framing: line endings, "data:" spacing, comments, event names, [DONE] */
export function sseBytes(R, events, { done = false, named = true } = {}) {
  const eol = R.pick(['\n', '\r\n', '\r']);
  let s = R.bool(0.2) ? ': keep-alive' + eol + eol : '';
  for (const [name, data] of events) {
    if (R.bool(0.1)) s += ':' + R.pick(['', ' ping', ' OPENROUTER PROCESSING']) + eol;
    if (named && name) s += 'event:' + (R.bool() ? ' ' : '') + name + eol;
    s += 'data:' + (R.bool(0.8) ? ' ' : '') + JSON.stringify(data) + eol + eol;
  }
  if (done) s += 'data: [DONE]' + eol + eol;
  return Buffer.from(s, 'utf8');
}
/** split bytes at random offsets (1-byte chunks, mid-codepoint and mid-CRLF splits included) */
export function chunks(R, buf) {
  const mode = R.int(4);
  if (mode === 0) return [buf];
  if (mode === 1) return [...buf].map(b => Buffer.from([b]));
  const out = []; let i = 0;
  while (i < buf.length) { const n = mode === 2 ? R.range(1, 7) : R.range(1, 300); out.push(buf.subarray(i, i + n)); i += n; }
  return out;
}
