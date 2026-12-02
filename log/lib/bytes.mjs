/* Byte helpers shared by the log, the batcher, the witness and the indexer. Node only (node:crypto). */
import { createHash, createPublicKey, createPrivateKey, sign as edSign, verify as edVerify } from 'node:crypto';

export const enc = new TextEncoder();
// ignoreBOM: a model string may begin with U+FEFF and must round-trip byte for byte (FZ-01)
export const dec = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true });

export function concat(...parts) {
  let n = 0;
  for (const p of parts) n += p.length;
  const out = new Uint8Array(n);
  let o = 0;
  for (const p of parts) { out.set(p, o); o += p.length; }
  return out;
}

export function sha256(...parts) {
  const h = createHash('sha256');
  for (const p of parts) h.update(typeof p === 'string' ? enc.encode(p) : p);
  return new Uint8Array(h.digest());
}
export function sha384(...parts) {
  const h = createHash('sha384');
  for (const p of parts) h.update(typeof p === 'string' ? enc.encode(p) : p);
  return new Uint8Array(h.digest());
}

export const equal = (a, b) => {
  if (!a || !b || a.length !== b.length) return false;
  let d = 0;
  for (let i = 0; i < a.length; i++) d |= a[i] ^ b[i];
  return d === 0;
};

export const hex = b => Buffer.from(b).toString('hex');
export function fromHex(h, len) {
  const s = String(h ?? '').replace(/^0x/, '');
  if (!/^([0-9a-fA-F]{2})*$/.test(s)) throw new Error('bad hex');
  const b = new Uint8Array(Buffer.from(s, 'hex'));
  if (len !== undefined && b.length !== len) throw new Error(`bad hex length ${b.length}, want ${len}`);
  return b;
}

export const u8 = n => Uint8Array.of(Number(n) & 0xff);
export function u16le(n) { const b = new Uint8Array(2); new DataView(b.buffer).setUint16(0, Number(n), true); return b; }
export function u32le(n) { const b = new Uint8Array(4); new DataView(b.buffer).setUint32(0, Number(n), true); return b; }
export function u64le(n) { const b = new Uint8Array(8); new DataView(b.buffer).setBigUint64(0, BigInt(n), true); return b; }
export const readU32 = (b, o = 0) => new DataView(b.buffer, b.byteOffset, b.byteLength).getUint32(o, true);
export const readU64 = (b, o = 0) => new DataView(b.buffer, b.byteOffset, b.byteLength).getBigUint64(o, true);

/* base58 (bitcoin alphabet), no dependency */
const A = '123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz';
const AI = Object.fromEntries([...A].map((c, i) => [c, i]));
export function b58(bytes) {
  let z = 0;
  while (z < bytes.length && bytes[z] === 0) z++;
  let n = 0n;
  for (const x of bytes) n = n * 256n + BigInt(x);
  let s = '';
  while (n > 0n) { s = A[Number(n % 58n)] + s; n /= 58n; }
  return '1'.repeat(z) + s;
}
export function fromB58(s, len) {
  s = String(s ?? '');
  if (!/^[1-9A-HJ-NP-Za-km-z]*$/.test(s) || !s.length) throw new Error('bad base58');
  let z = 0;
  while (z < s.length && s[z] === '1') z++;
  let n = 0n;
  for (const c of s) n = n * 58n + BigInt(AI[c]);
  const body = [];
  while (n > 0n) { body.unshift(Number(n & 255n)); n >>= 8n; }
  const out = Uint8Array.from([...new Array(z).fill(0), ...body]);
  if (len !== undefined && out.length !== len) throw new Error(`bad base58 length ${out.length}, want ${len}`);
  return out;
}

/* Ed25519 through node:crypto. A Solana keypair file is 64 bytes: seed ‖ public key. */
const SPKI = Buffer.from('302a300506032b6570032100', 'hex');
const PKCS8 = Buffer.from('302e020100300506032b657004220420', 'hex');
export function edVerify32(pub, msg, sig) {
  if (!pub || pub.length !== 32 || !sig || sig.length !== 64) return false;
  try {
    return edVerify(null, Buffer.from(msg), createPublicKey({ key: Buffer.concat([SPKI, Buffer.from(pub)]), format: 'der', type: 'spki' }), Buffer.from(sig));
  } catch { return false; }
}
export function signer(secret64) {
  const s = Uint8Array.from(secret64);
  if (s.length !== 64) throw new Error('a keypair is 64 bytes');
  const key = createPrivateKey({ key: Buffer.concat([PKCS8, Buffer.from(s.slice(0, 32))]), format: 'der', type: 'pkcs8' });
  const publicKey = s.slice(32);
  const derived = new Uint8Array(createPublicKey(key).export({ format: 'der', type: 'spki' })).slice(12);
  if (!equal(derived, publicKey)) throw new Error('keypair halves do not match');
  return { publicKey, address: b58(publicKey), sign: msg => new Uint8Array(edSign(null, Buffer.from(msg), key)), secretKey: s };
}
