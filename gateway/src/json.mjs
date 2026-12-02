// Strict JSON in, RFC 8785 (JCS) out. CONTRACT §4: a request or response body is committed as the JCS form of the value it parses
// to. Two different texts must never parse to two values that the provider reads differently but that share one commit, so the
// parser refuses what JSON.parse would silently resolve: duplicate object keys (JSON.parse keeps the last, many servers keep the
// first), lone UTF-16 surrogates (no JCS form), integers outside the IEEE-754 safe range (int64 readers would see another value),
// invalid UTF-8, a byte order mark, nesting deeper than MAX_DEPTH, and the key `__proto__` (no provider API uses it; refusing it keeps
// every later object copy free of prototype tricks).

export const MAX_DEPTH = 128; // the SDK's limit: every body the gateway seals, the SDK can re-canonicalise
const SAFE = Number.MAX_SAFE_INTEGER;

export class StrictJsonError extends Error {
  constructor(msg, pos) { super(`strict json: ${msg} at ${pos}`); this.code = 'strict_json'; this.pos = pos; }
}

const utf8 = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true });

/** Parse bytes (Buffer/Uint8Array) or a string strictly. */
export function parseStrict(input) {
  let s;
  if (typeof input === 'string') s = input;
  else {
    try { s = utf8.decode(input); } catch { throw new StrictJsonError('invalid UTF-8', 0); }
  }
  if (s.charCodeAt(0) === 0xfeff) throw new StrictJsonError('byte order mark', 0);
  const p = new Parser(s);
  p.ws();
  const v = p.value(0);
  p.ws();
  if (p.i !== s.length) throw new StrictJsonError('trailing data', p.i);
  return v;
}

class Parser {
  constructor(s) { this.s = s; this.i = 0; }
  ws() {
    const s = this.s;
    let i = this.i;
    for (;;) {
      const c = s.charCodeAt(i);
      if (c === 0x20 || c === 0x0a || c === 0x0d || c === 0x09) i++;
      else break;
    }
    this.i = i;
  }
  value(depth) {
    if (depth > MAX_DEPTH) throw new StrictJsonError('nesting too deep', this.i);
    const c = this.s.charCodeAt(this.i);
    if (c === 0x7b) return this.object(depth + 1);
    if (c === 0x5b) return this.array(depth + 1);
    if (c === 0x22) return this.string();
    if (c === 0x2d || (c >= 0x30 && c <= 0x39)) return this.number();
    if (this.s.startsWith('true', this.i)) { this.i += 4; return true; }
    if (this.s.startsWith('false', this.i)) { this.i += 5; return false; }
    if (this.s.startsWith('null', this.i)) { this.i += 4; return null; }
    throw new StrictJsonError(Number.isNaN(c) ? 'unexpected end' : 'unexpected character', this.i);
  }
  object(depth) {
    this.i++;
    const o = {};
    const seen = new Set();
    this.ws();
    if (this.s.charCodeAt(this.i) === 0x7d) { this.i++; return o; }
    for (;;) {
      this.ws();
      if (this.s.charCodeAt(this.i) !== 0x22) throw new StrictJsonError('expected key', this.i);
      const at = this.i;
      const k = this.string();
      if (seen.has(k)) throw new StrictJsonError(`duplicate key ${JSON.stringify(k.slice(0, 40))}`, at);
      if (k === '__proto__') throw new StrictJsonError('key __proto__', at);
      seen.add(k);
      this.ws();
      if (this.s.charCodeAt(this.i) !== 0x3a) throw new StrictJsonError('expected colon', this.i);
      this.i++;
      this.ws();
      const v = this.value(depth);
      o[k] = v;
      this.ws();
      const c = this.s.charCodeAt(this.i);
      if (c === 0x2c) { this.i++; continue; }
      if (c === 0x7d) { this.i++; return o; }
      throw new StrictJsonError('expected , or }', this.i);
    }
  }
  array(depth) {
    this.i++;
    const a = [];
    this.ws();
    if (this.s.charCodeAt(this.i) === 0x5d) { this.i++; return a; }
    for (;;) {
      this.ws();
      a.push(this.value(depth));
      this.ws();
      const c = this.s.charCodeAt(this.i);
      if (c === 0x2c) { this.i++; continue; }
      if (c === 0x5d) { this.i++; return a; }
      throw new StrictJsonError('expected , or ]', this.i);
    }
  }
  string() {
    const s = this.s;
    let i = this.i + 1;
    let out = '';
    let run = i;
    for (;;) {
      if (i >= s.length) throw new StrictJsonError('unterminated string', this.i);
      const c = s.charCodeAt(i);
      if (c === 0x22) { out += s.slice(run, i); this.i = i + 1; break; }
      if (c < 0x20) throw new StrictJsonError('control character in string', i);
      if (c >= 0xd800 && c <= 0xdfff) {
        // raw surrogates only arrive as valid pairs from UTF-8, but a JS string input may hold a lone one
        const d = s.charCodeAt(i + 1);
        if (c > 0xdbff || !(d >= 0xdc00 && d <= 0xdfff)) throw new StrictJsonError('lone surrogate', i);
        i += 2;
        continue;
      }
      if (c !== 0x5c) { i++; continue; }
      out += s.slice(run, i);
      const e = s.charCodeAt(i + 1);
      i += 2;
      switch (e) {
        case 0x22: out += '"'; break;
        case 0x5c: out += '\\'; break;
        case 0x2f: out += '/'; break;
        case 0x62: out += '\b'; break;
        case 0x66: out += '\f'; break;
        case 0x6e: out += '\n'; break;
        case 0x72: out += '\r'; break;
        case 0x74: out += '\t'; break;
        case 0x75: {
          const u = hex4(s, i);
          i += 4;
          if (u >= 0xd800 && u <= 0xdbff) {
            if (s.charCodeAt(i) !== 0x5c || s.charCodeAt(i + 1) !== 0x75) throw new StrictJsonError('lone surrogate escape', i);
            const lo = hex4(s, i + 2);
            if (!(lo >= 0xdc00 && lo <= 0xdfff)) throw new StrictJsonError('lone surrogate escape', i);
            out += String.fromCharCode(u, lo);
            i += 6;
          } else if (u >= 0xdc00 && u <= 0xdfff) {
            throw new StrictJsonError('lone surrogate escape', i);
          } else out += String.fromCharCode(u);
          break;
        }
        default: throw new StrictJsonError('bad escape', i - 1);
      }
      run = i;
    }
    return out;
  }
  number() {
    const s = this.s;
    const start = this.i;
    let i = start;
    if (s.charCodeAt(i) === 0x2d) i++;
    const d0 = s.charCodeAt(i);
    if (d0 === 0x30) i++;
    else if (d0 >= 0x31 && d0 <= 0x39) { while (isDigit(s.charCodeAt(i))) i++; }
    else throw new StrictJsonError('bad number', i);
    if (s.charCodeAt(i) === 0x2e) {
      i++;
      if (!isDigit(s.charCodeAt(i))) throw new StrictJsonError('bad fraction', i);
      while (isDigit(s.charCodeAt(i))) i++;
    }
    const e = s.charCodeAt(i);
    if (e === 0x65 || e === 0x45) {
      i++;
      const sg = s.charCodeAt(i);
      if (sg === 0x2b || sg === 0x2d) i++;
      if (!isDigit(s.charCodeAt(i))) throw new StrictJsonError('bad exponent', i);
      while (isDigit(s.charCodeAt(i))) i++;
    }
    const text = s.slice(start, i);
    const n = Number(text);
    if (!Number.isFinite(n)) throw new StrictJsonError('number out of range', start);
    // audit AP-23: an integral value beyond 2^53-1 is refused in any notation (12345678901234567890e0 included)
    if (Number.isInteger(n) && Math.abs(n) > SAFE) throw new StrictJsonError('integer beyond 2^53-1', start);
    this.i = i;
    return n;
  }
}

const isDigit = c => c >= 0x30 && c <= 0x39;
function hex4(s, i) {
  const h = s.slice(i, i + 4);
  if (!/^[0-9a-fA-F]{4}$/.test(h)) throw new StrictJsonError('bad \\u escape', i);
  return parseInt(h, 16);
}

/** RFC 8785 canonical form. Object keys sorted by UTF-16 code units; ECMAScript number and string serialization; no whitespace. */
export function jcs(v) {
  if (v === null) return 'null';
  switch (typeof v) {
    case 'boolean': return v ? 'true' : 'false';
    case 'string': return JSON.stringify(v);
    case 'number':
      if (!Number.isFinite(v)) throw Error('jcs: non-finite number');
      return JSON.stringify(v);
    case 'object': {
      if (Array.isArray(v)) return '[' + v.map(x => jcs(x === undefined ? null : x)).join(',') + ']';
      const keys = Object.keys(v).filter(k => v[k] !== undefined).sort();
      let o = '{';
      for (let j = 0; j < keys.length; j++) o += (j ? ',' : '') + JSON.stringify(keys[j]) + ':' + jcs(v[keys[j]]);
      return o + '}';
    }
    default: throw Error('jcs: unsupported ' + typeof v);
  }
}
export const jcsBytes = v => Buffer.from(jcs(v), 'utf8');
