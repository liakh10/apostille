/* A minimal DER reader and writer: enough to read X.509 extensions (VCEK TCB values, the Intel SGX extension) and to
   write the test fixtures' extensions. No dependency. */

export function readTlv(b, o = 0) {
  if (o + 2 > b.length) throw new Error('DER truncated');
  const tag = b[o];
  let len = b[o + 1], hdr = 2;
  if (len & 0x80) {
    const n = len & 0x7f;
    if (n === 0 || n > 4 || o + 2 + n > b.length) throw new Error('DER bad length');
    len = 0;
    for (let i = 0; i < n; i++) len = len * 256 + b[o + 2 + i];
    hdr = 2 + n;
  }
  if (o + hdr + len > b.length) throw new Error('DER value truncated');
  return { tag, start: o, hdr, len, end: o + hdr + len, value: b.subarray(o + hdr, o + hdr + len) };
}
export function children(b) {
  const out = [];
  for (let o = 0; o < b.length;) { const t = readTlv(b, o); out.push(t); o = t.end; }
  return out;
}
export function oidString(v) {
  const parts = [Math.floor(v[0] / 40), v[0] % 40];
  let n = 0;
  for (let i = 1; i < v.length; i++) { n = n * 128 + (v[i] & 0x7f); if (!(v[i] & 0x80)) { parts.push(n); n = 0; } }
  return parts.join('.');
}
export function intValue(v) { let n = 0n; for (const x of v) n = n * 256n + BigInt(x); if (v.length && v[0] & 0x80) n -= 1n << BigInt(8 * v.length); return n; }

/** extensions of a DER certificate: Map oid → {critical, value (the OCTET STRING contents)} */
export function certExtensions(der) {
  const cert = readTlv(der, 0);
  const tbs = readTlv(cert.value, 0);
  const out = new Map();
  for (const c of children(tbs.value)) {
    if (c.tag !== 0xa3) continue;
    const seq = readTlv(c.value, 0);
    for (const ext of children(seq.value)) {
      const parts = children(ext.value);
      const oid = oidString(parts[0].value);
      const critical = parts.length === 3 && parts[1].tag === 0x01 && parts[1].value[0] !== 0;
      const val = parts[parts.length - 1];
      if (val.tag !== 0x04) throw new Error('extension value is not an OCTET STRING');
      if (out.has(oid)) throw new Error(`duplicate extension ${oid}`);
      out.set(oid, { critical, value: val.value });
    }
  }
  return out;
}

/* writer */
const lenBytes = n => n < 128 ? [n] : n < 256 ? [0x81, n] : n < 65536 ? [0x82, n >> 8, n & 255] : [0x83, n >> 16, (n >> 8) & 255, n & 255];
export const tlv = (tag, v) => Uint8Array.from([tag, ...lenBytes(v.length), ...v]);
export const seq = (...xs) => tlv(0x30, Uint8Array.from(xs.flatMap(x => [...x])));
export const octet = v => tlv(0x04, v);
export const ia5 = s => tlv(0x16, new TextEncoder().encode(s));
export function int(n) {
  n = BigInt(n);
  const bytes = [];
  do { bytes.unshift(Number(n & 255n)); n >>= 8n; } while (n > 0n);
  if (bytes[0] & 0x80) bytes.unshift(0);
  return tlv(0x02, Uint8Array.from(bytes));
}
export const enumerated = n => { const i = int(n); i[0] = 0x0a; return i; };
export function oid(s) {
  const p = s.split('.').map(Number);
  const out = [p[0] * 40 + p[1]];
  for (const x of p.slice(2)) {
    const stack = [x & 0x7f];
    let v = Math.floor(x / 128);
    while (v > 0) { stack.unshift((v & 0x7f) | 0x80); v = Math.floor(v / 128); }
    out.push(...stack);
  }
  return tlv(0x06, Uint8Array.from(out));
}
