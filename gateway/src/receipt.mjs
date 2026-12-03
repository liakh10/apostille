// APOSTILLE-1 receipt bytes (CONTRACT §3), the leaf, the promise and the signed head. Borsh, little-endian; strings are UTF-8 with a
// u8 length prefix (CONTRACT §0) and at most 64 bytes. Ed25519 through node:crypto (no dependencies inside the enclave).
import crypto from 'node:crypto';

export const TAG_LEAF = Buffer.from('APOSTILLE-1');
export const TAG_PROMISE = Buffer.from('APOSTILLE-PROMISE-2');
export const TAG_HEAD = Buffer.from('APOSTILLE-HEAD-2');
export const TAG_TAB = Buffer.from('APOSTILLE-TAB-2');
export const TAG_SETTLE = Buffer.from('APOSTILLE-SETTLE-2');
export const TAG_RESERVE = Buffer.from('APOSTILLE-RESERVE-1');
export const TAG_NOTARY = Buffer.from('APOSTILLE-NOTARY-1');
export const TAG_METER = Buffer.from('APOSTILLE-METER-1');
export const TAG_REQ = Buffer.from('APOSTILLE-REQ-1');
export const TAG_RESP = Buffer.from('APOSTILLE-RESP-1');
export const ZERO32 = Buffer.alloc(32);
export const MAX_MODEL_BYTES = 64;

export const FLAG = {
  streamed: 1 << 0,
  salted: 1 << 1,
  published: 1 << 2,
  // bits 3-4: grade (0 B, 1 A, 2 A+)
  upstreamError: 1 << 5,
  exempt: 1 << 6,
  x402: 1 << 7,
};
export const GRADE = { B: 0, A: 1, 'A+': 2 };
export const gradeBits = g => (GRADE[g] ?? 0) << 3;
export const gradeOf = flags => ['B', 'A', 'A+', '?'][(flags >> 3) & 3];

export const sha256 = (...parts) => {
  const h = crypto.createHash('sha256');
  for (const p of parts) h.update(p);
  return h.digest();
};

/** UTF-8 bytes of s cut at a character boundary to at most max bytes. */
export function boundedUtf8(s, max = MAX_MODEL_BYTES) {
  const b = Buffer.from(String(s ?? ''), 'utf8');
  if (b.length <= max) return b;
  let n = max;
  while (n > 0 && (b[n] & 0xc0) === 0x80) n--; // b[n] is the first byte left out: back up while it continues a character
  return b.subarray(0, n);
}

const FIELDS = [
  ['version', 'u8'], ['notary', 'b32'], ['batch_seq', 'u64'], ['leaf_index', 'u32'], ['provider_id', 'u16'], ['endpoint_id', 'u16'],
  ['model_requested', 'str'], ['model_reported', 'str'], ['request_commit', 'b32'], ['response_commit', 'b32'], ['usage_in', 'u32'],
  ['usage_out', 'u32'], ['provider_request_id_hash', 'b32'], ['tls_spki_hash', 'b32'], ['after_blockhash', 'b32'], ['after_slot', 'u64'],
  ['t_start_ms', 'u64'], ['t_end_ms', 'u64'], ['tab', 'b32'], ['flags', 'u16'],
];
export const RECEIPT_FIELDS = FIELDS.map(f => f[0]);

const U = { u8: 1, u16: 2, u32: 4, u64: 8 };
const UTF8 = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true });
function asBig(v, name) {
  const b = typeof v === 'bigint' ? v : BigInt(v ?? 0);
  if (b < 0n || b >= 1n << 64n) throw Error(`receipt: ${name} out of range`);
  return b;
}

/** Borsh bytes of a receipt. Byte fields take Buffer/Uint8Array (32 bytes); integers take number|bigint|decimal string. */
export function encodeReceipt(r) {
  const parts = [];
  for (const [name, t] of FIELDS) {
    const v = r[name];
    if (t === 'b32') {
      const b = v === undefined ? ZERO32 : Buffer.from(v);
      if (b.length !== 32) throw Error(`receipt: ${name} must be 32 bytes`);
      parts.push(b);
    } else if (t === 'str') {
      const s = Buffer.isBuffer(v) ? v : boundedUtf8(v);
      if (s.length > MAX_MODEL_BYTES) throw Error(`receipt: ${name} longer than ${MAX_MODEL_BYTES} bytes`);
      parts.push(Buffer.from([s.length]), s);
    } else {
      const n = U[t];
      const b = Buffer.alloc(n);
      const x = asBig(v, name);
      if (x >= 1n << BigInt(8 * n)) throw Error(`receipt: ${name} out of range for ${t}`);
      if (n === 8) b.writeBigUInt64LE(x); else b.writeUIntLE(Number(x), 0, n);
      parts.push(b);
    }
  }
  return Buffer.concat(parts);
}

/** Inverse of encodeReceipt. u64 come back as decimal strings, bytes as Buffers. Throws on trailing bytes. */
export function decodeReceipt(buf) {
  const b = Buffer.from(buf);
  let o = 0;
  const r = {};
  const need = n => { if (o + n > b.length) throw Error('receipt: truncated'); };
  for (const [name, t] of FIELDS) {
    if (t === 'b32') { need(32); r[name] = b.subarray(o, o + 32); o += 32; }
    else if (t === 'str') {
      need(1);
      const n = b[o++];
      if (n > MAX_MODEL_BYTES) throw Error(`receipt: ${name} too long`);
      need(n);
      r[name] = UTF8.decode(b.subarray(o, o + n)); // ignoreBOM: a leading U+FEFF is data, not a mark (fuzz FZ-01)
      o += n;
    } else {
      const n = U[t];
      need(n);
      r[name] = n === 8 ? b.readBigUInt64LE(o).toString() : b.readUIntLE(o, n);
      o += n;
    }
  }
  if (o !== b.length) throw Error('receipt: trailing bytes');
  if (r.version !== 1) throw Error('receipt: unknown version');
  if (r.flags & 0xff00) throw Error('receipt: reserved flag bits set'); // like the program's parse_receipt
  if (((r.flags >> 3) & 3) === 3) throw Error('receipt: grade 3 is not defined');
  return r;
}

export const leafOf = receiptBytes => sha256(Buffer.from([0]), TAG_LEAF, receiptBytes);

const u64 = v => { const b = Buffer.alloc(8); b.writeBigUInt64LE(asBig(v, 'u64')); return b; };
const u32 = v => { const b = Buffer.alloc(4); b.writeUInt32LE(Number(v)); return b; };

// The program owns these bytes (program/test/vectors.json); gateway/test/program-vectors.test.mjs pins them byte for byte. Since audit
// A2-09 every signed message carries the cluster `domain` (Config.domain = the cluster's genesis hash) right after the program id.
/** promise (167 B) = "APOSTILLE-PROMISE-2" || program_id || domain || notary || u64 seq || u32 index || leaf || u64 issue_slot */
export const promiseMessage = ({ programId, domain, notary, seq, index, leaf, issueSlot }) =>
  Buffer.concat([TAG_PROMISE, b32(programId), b32(domain), b32(notary), u64(seq), u32(index), b32(leaf), u64(issueSlot)]);
/** head (172 B) = "APOSTILLE-HEAD-2" || program_id || domain || notary || u64 seq || u32 size || root || u64 first_after || u64 last_after */
export const headMessage = ({ programId, domain, notary, seq, size, root, firstAfterSlot, lastAfterSlot }) =>
  Buffer.concat([TAG_HEAD, b32(programId), b32(domain), b32(notary), u64(seq), u32(size), b32(root), u64(firstAfterSlot), u64(lastAfterSlot)]);
/** settle (186 B) = "APOSTILLE-SETTLE-2" || program_id || domain || tab || u64 generation || u64 paid || u64 exempt || u64 in || u64 out || meter_root */
export const settleMessage = ({ programId, domain, tab, generation, paid, exempt, tokensIn, tokensOut, meterRoot }) =>
  Buffer.concat([TAG_SETTLE, b32(programId), b32(domain), b32(tab), u64(generation), u64(paid), u64(exempt), u64(tokensIn), u64(tokensOut), b32(meterRoot)]);
/** reserve (131 B) = "APOSTILLE-RESERVE-1" || program_id || domain || tab || u64 generation || u64 reserved (cumulative lamports) */
export const reserveMessage = ({ programId, domain, tab, generation, reserved }) =>
  Buffer.concat([TAG_RESERVE, b32(programId), b32(domain), b32(tab), u64(generation), u64(reserved)]);
/** tab token signature (gateway §8, AP-17 + A2-09) = "APOSTILLE-TAB-2" || program_id || domain || tab || session_pubkey || u64 expires_slot */
export const tabMessage = (programId, domain, tab, sessionPub, expiresSlot) => Buffer.concat([TAG_TAB, b32(programId), b32(domain), b32(tab), b32(sessionPub), u64(expiresSlot)]);
const b32 = v => { const b = Buffer.from(v); if (b.length !== 32) throw Error('want 32 bytes'); return b; };
export const notaryReportData = (programId, notaryPub) => {
  const d = Buffer.alloc(64);
  sha256(TAG_NOTARY, Buffer.from(programId), Buffer.from(notaryPub)).copy(d, 0);
  return d;
};

// Ed25519 with raw 32-byte keys.
const PKCS8_PREFIX = Buffer.from('302e020100300506032b657004220420', 'hex');
const SPKI_PREFIX = Buffer.from('302a300506032b6570032100', 'hex');
export const privateKeyFromSeed = seed => crypto.createPrivateKey({ key: Buffer.concat([PKCS8_PREFIX, Buffer.from(seed)]), format: 'der', type: 'pkcs8' });
export const publicKeyFromRaw = pub => crypto.createPublicKey({ key: Buffer.concat([SPKI_PREFIX, Buffer.from(pub)]), format: 'der', type: 'spki' });
export const rawPublicKey = key => crypto.createPublicKey(key).export({ format: 'der', type: 'spki' }).subarray(12);
export const sign = (privateKey, msg) => crypto.sign(null, msg, privateKey);
export function verify(pubRaw, msg, sig) {
  try { return crypto.verify(null, msg, publicKeyFromRaw(pubRaw), Buffer.from(sig)); } catch { return false; }
}
