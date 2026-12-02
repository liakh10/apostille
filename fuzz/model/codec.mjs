// The receipt, promise, head, cosign-sample, report_data and tab-token bytes, written from CONTRACT §0 and §3 (draft of 2026-12-02),
// NOT from the program or gateway code. The field table below is the single place the layout lives: when the program agent fixes the
// order and sizes in CONTRACT §3, change LAYOUT (and STR_PREFIX) and every suite follows. Open contract points are marked OPEN(n) and
// listed in fuzz/INVARIANTS.md §Open.
import crypto from 'node:crypto';
import { sha256 } from '../lib/rng.mjs';

export const TAG = {
  LEAF: 'APOSTILLE-1', PROMISE: 'APOSTILLE-PROMISE-1', HEAD: 'APOSTILLE-HEAD-1', NOTARY: 'APOSTILLE-NOTARY-1',
  TAB: 'APOSTILLE-TAB-1', COSIGN: 'APOSTILLE-COSIGN-2', SETTLE: 'APOSTILLE-SETTLE-1', BATCH: 'APOSTILLE-BATCH-2',
};
export const MAX_STR = 64;
// OPEN(1): CONTRACT §0 says strings are length-prefixed u8; Borsh's own String is u32-prefixed. The model follows §0 (u8); set
// APOSTILLE_STR_PREFIX=4 to model plain Borsh. Both are checked for injectivity; the vectors decide which one the program uses.
export const STR_PREFIX = Number(process.env.APOSTILLE_STR_PREFIX || 1);

// [name, kind]   kinds: u8 u16 u32 u64 key(32) h32(32) str(<=64)
export const LAYOUT = [
  ['version', 'u8'], ['notary', 'key'], ['batch_seq', 'u64'], ['leaf_index', 'u32'], ['provider_id', 'u16'], ['endpoint_id', 'u16'],
  ['model_requested', 'str'], ['model_reported', 'str'], ['request_commit', 'h32'], ['response_commit', 'h32'],
  ['usage_in', 'u32'], ['usage_out', 'u32'], ['provider_request_id_hash', 'h32'], ['tls_spki_hash', 'h32'],
  ['after_blockhash', 'h32'], ['after_slot', 'u64'], ['t_start_ms', 'u64'], ['t_end_ms', 'u64'], ['tab', 'key'], ['flags', 'u16'],
];
export const FIXED = { u8: 1, u16: 2, u32: 4, u64: 8, key: 32, h32: 32 };
export const PROVIDERS = { 1: 'anthropic', 2: 'openai', 3: 'google', 4: 'xai', 5: 'openrouter' }; // 0 reserved
// bit6 exempt and bit7 x402 per the gateway's §3 proposal on BOARD (12-02); bits 8-15 reserved and zero in version 1
export const FLAG = { STREAMED: 1, SALTED: 2, PUBLISHED: 4, GRADE_SHIFT: 3, GRADE_MASK: 3 << 3, UPSTREAM_ERROR: 32, EXEMPT: 64, X402: 128, RESERVED: 0xff00 };
export const grade = flags => (flags & FLAG.GRADE_MASK) >> FLAG.GRADE_SHIFT; // 0 B, 1 A, 2 A+, 3 invalid (OPEN(5))

const u = (n, w) => { const b = Buffer.alloc(w); if (w === 8) b.writeBigUInt64LE(BigInt(n)); else b.writeUIntLE(Number(n), 0, w); return b; };
export const u16 = n => u(n, 2), u32 = n => u(n, 4), u64 = n => u(n, 8);

export class CodecError extends Error {}

/** Receipt → bytes. Throws CodecError on any value the contract forbids (the encoder must never silently truncate). */
export function encodeReceipt(r) {
  const out = [];
  for (const [name, kind] of LAYOUT) {
    const v = r[name];
    if (v === undefined) throw new CodecError(`missing ${name}`);
    if (kind === 'str') {
      const s = Buffer.isBuffer(v) ? v : Buffer.from(String(v), 'utf8');
      if (s.length > MAX_STR) throw new CodecError(`${name} longer than ${MAX_STR} bytes`);
      out.push(u(s.length, STR_PREFIX), s);
    } else if (kind === 'key' || kind === 'h32') {
      const b = Buffer.from(v);
      if (b.length !== 32) throw new CodecError(`${name} not 32 bytes`);
      out.push(b);
    } else {
      const w = FIXED[kind], max = (1n << BigInt(8 * w)) - 1n, n = BigInt(v);
      if (n < 0n || n > max) throw new CodecError(`${name} out of ${kind}`);
      out.push(u(n, w));
    }
  }
  return Buffer.concat(out);
}

/** bytes → Receipt; strict: rejects short input, trailing bytes, strings over 64 bytes, invalid UTF-8 (OPEN(4)). */
export function decodeReceipt(buf, { strictUtf8 = true } = {}) {
  let o = 0; const r = {};
  const need = n => { if (o + n > buf.length) throw new CodecError('short'); };
  for (const [name, kind] of LAYOUT) {
    if (kind === 'str') {
      need(STR_PREFIX); const n = buf.readUIntLE(o, STR_PREFIX); o += STR_PREFIX;
      if (n > MAX_STR) throw new CodecError(`${name} length ${n} > ${MAX_STR}`);
      need(n); const s = buf.subarray(o, o + n); o += n;
      if (strictUtf8 && !Buffer.from(s.toString('utf8'), 'utf8').equals(s)) throw new CodecError(`${name} not UTF-8`);
      r[name] = s.toString('utf8');
    } else if (kind === 'key' || kind === 'h32') { need(32); r[name] = Buffer.from(buf.subarray(o, o + 32)); o += 32; }
    else { const w = FIXED[kind]; need(w); r[name] = w === 8 ? buf.readBigUInt64LE(o) : buf.readUIntLE(o, w); o += w; }
  }
  if (o !== buf.length) throw new CodecError('trailing bytes');
  return r;
}

export const receiptSize = r => LAYOUT.reduce((n, [name, kind]) => n + (kind === 'str' ? STR_PREFIX + Buffer.byteLength(Buffer.isBuffer(r[name]) ? r[name] : String(r[name])) : FIXED[kind]), 0);
export const MIN_SIZE = LAYOUT.reduce((n, [, k]) => n + (k === 'str' ? STR_PREFIX : FIXED[k]), 0);

/** leaf = sha256(0x00 || "APOSTILLE-1" || borsh(Receipt)) — already the RFC 6962 leaf hash. */
export const leafOfBytes = bytes => sha256(Buffer.from([0]), Buffer.from(TAG.LEAF), bytes);
export const leaf = r => leafOfBytes(encodeReceipt(r));

// promise (CONTRACT §3, fixed 12-02, AP-01/AP-02): tag || program_id || notary || u64 seq || u32 index || leaf || u64 issue_slot = 135 B.
// The skeleton's 63 B form (tag || seq || index || leaf) is kept as promiseMsgV0 for the domain checks only.
export const promiseMsgV0 = (seq, index, leafHash) => Buffer.concat([Buffer.from(TAG.PROMISE), u64(seq), u32(index), Buffer.from(leafHash)]);
export const promiseMsg = (programId, notary, seq, index, leafHash, issueSlot) =>
  Buffer.concat([Buffer.from(TAG.PROMISE), Buffer.from(programId), Buffer.from(notary), u64(seq), u32(index), Buffer.from(leafHash), u64(issueSlot)]);
// OPEN(2): the head. CONTRACT §3 draft: tag || program_id || notary || u64 seq || size || root, size width unstated (u32 here). The
// gateway's proposal (BOARD 12-02) appends u64 first_after_slot || u64 last_after_slot so every post_batch argument is signed.
// APOSTILLE_HEAD=gateway selects that form; both are fuzzed for domain separation.
export const HEAD_FORM = process.env.APOSTILLE_HEAD || 'gateway'; // CONTRACT §3 fixed: 140 B with the after range
export const headMsg = (programId, notary, seq, size, root, firstAfter = 0n, lastAfter = 0n, form = HEAD_FORM) =>
  Buffer.concat([Buffer.from(TAG.HEAD), Buffer.from(programId), Buffer.from(notary), u64(seq), u32(size), Buffer.from(root),
    ...(form === 'gateway' ? [u64(firstAfter), u64(lastAfter)] : [])]);

/** settle message (CONTRACT §3): tag || program_id || tab || u64 generation || u64 paid || u64 exempt || u64 tokens_in || u64 tokens_out || meter_root = 154 B */
export const settleMsg = (programId, tab, generation, paid, exempt, tin, tout, meterRoot) => Buffer.concat([Buffer.from(TAG.SETTLE), Buffer.from(programId),
  Buffer.from(tab), u64(generation), u64(paid), u64(exempt), u64(tin), u64(tout), Buffer.from(meterRoot)]);
/** signers_hash: h0 = 32 zero bytes, h(i+1) = sha256(h(i) || witness_pubkey(i)) in cosign order */
export const signersHash = signers => signers.reduce((h, w) => sha256(h, Buffer.from(w)), Buffer.alloc(32));
/** batch leaf v2 (CONTRACT §3): sha256(0x00 || "APOSTILLE-BATCH-2" || u64 seq || u32 size || root || u64 posted_slot || u8 cosigns || signers_hash) */
export const batchLeaf = (seq, size, root, postedSlot, cosigns, sHash) =>
  sha256(Buffer.from([0]), Buffer.from(TAG.BATCH), u64(seq), u32(size), Buffer.from(root), u64(postedSlot), Buffer.from([cosigns]), Buffer.from(sHash));

/** cosign sample (CONTRACT §3, v2 AP-16): u32_le(sha256("APOSTILLE-COSIGN-2" || seed || root || witness)[0..4]) mod size, seed = the
 *  SlotHashes hash of the oldest slot ≥ posted_slot + cosign_delay. size 0 → null. */
export function sampleIndex(seed, root, witness, size) {
  if (!size) return null;
  return sha256(Buffer.from(TAG.COSIGN), Buffer.from(seed), Buffer.from(root), Buffer.from(witness)).readUInt32LE(0) % size;
}
/** the model's stand-in for a slot hash (props suites; the chain driver reads the real SlotHashes sysvar) */
export const fakeSlotHash = slot => sha256(Buffer.from('fuzz-slot-hash'), u64(slot));

/** report_data (64 bytes) = sha256("APOSTILLE-NOTARY-1" || program_id || notary) || 32 zero bytes */
export const reportData = (programId, notary) => Buffer.concat([sha256(Buffer.from(TAG.NOTARY), Buffer.from(programId), Buffer.from(notary)), Buffer.alloc(32)]);

/* ------------------------------------------------------------------ Ed25519 (node:crypto, raw 32-byte keys) */
const PKCS8 = Buffer.from('302e020100300506032b657004220420', 'hex');
const SPKI = Buffer.from('302a300506032b6570032100', 'hex');
export function keypair(seed32) {
  const priv = crypto.createPrivateKey({ key: Buffer.concat([PKCS8, Buffer.from(seed32)]), format: 'der', type: 'pkcs8' });
  const pub = crypto.createPublicKey(priv).export({ format: 'der', type: 'spki' }).subarray(12);
  return { priv, pub: Buffer.from(pub) };
}
export const sign = (kp, msg) => crypto.sign(null, Buffer.from(msg), kp.priv);
export function verifySig(pub32, msg, sig) {
  if (!sig || sig.length !== 64 || !pub32 || pub32.length !== 32) return false;
  try { return crypto.verify(null, Buffer.from(msg), crypto.createPublicKey({ key: Buffer.concat([SPKI, Buffer.from(pub32)]), format: 'der', type: 'spki' }), Buffer.from(sig)); }
  catch { return false; }
}

/* ------------------------------------------------------------------ tab token */
// CONTRACT notes: base64url(tab || expires_slot || sig) with sig over "APOSTILLE-TAB-1" || tab || expires_slot. That form carries no
// session pubkey while Tab stores only session_key_hash, so nobody can check it (OPEN(3), raised by the gateway too). The model uses
// the gateway/devx form from BOARD 12-02: base64url(tab32 || session_pubkey32 || u64 expires_slot || sig64), sig over
// "APOSTILLE-TAB-1" || tab || session_pubkey || expires_slot, and sha256(session_pubkey) must equal Tab.session_key_hash.
// AP-17 (audit, adopted by devx 12-02): the signature also covers program_id (the audience) right after the tag
export const tabMsg = (programId, tab, pk, expires) => Buffer.concat([Buffer.from(TAG.TAB), Buffer.from(programId), Buffer.from(tab), Buffer.from(pk), u64(expires)]);
export function tabToken(programId, sessionKp, tab, expires) {
  return Buffer.concat([Buffer.from(tab), sessionKp.pub, u64(expires), sign(sessionKp, tabMsg(programId, tab, sessionKp.pub, expires))]).toString('base64url');
}
export function checkTabToken(token, { programId, tab, sessionKeyHash, slot }) {
  if (typeof token !== 'string' || !/^[A-Za-z0-9_-]+$/.test(token)) return 'format';
  const b = Buffer.from(token, 'base64url');
  if (b.toString('base64url') !== token) return 'non-canonical base64url';
  if (b.length !== 32 + 32 + 8 + 64) return 'length';
  const t = b.subarray(0, 32), pk = b.subarray(32, 64), exp = b.readBigUInt64LE(64), sig = b.subarray(72);
  if (!t.equals(Buffer.from(tab))) return 'tab';
  if (BigInt(slot) > exp) return 'expired';
  if (!sha256(pk).equals(Buffer.from(sessionKeyHash))) return 'session key';
  if (!verifySig(pk, tabMsg(programId, t, pk, exp), sig)) return 'signature';
  return null;
}
