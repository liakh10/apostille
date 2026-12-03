/* CONTRACT §3 bytes as the log side reads them: the APOSTILLE-1 receipt (borsh), its leaf, the promise, the signed head,
   plus §5–§7 derived values (cosign sample, epoch leaf, measurement digest, report_data). The program owns the final
   order; `test/vectors.test.mjs` re-checks every function here against `program/test/vectors.json` when it exists. */
import { concat, sha256, u8, u16le, u32le, u64le, enc, dec, equal, edVerify32, b58, fromB58 } from './bytes.mjs';

export const TAG = {
  LEAF: 'APOSTILLE-1', PROMISE: 'APOSTILLE-PROMISE-2', HEAD: 'APOSTILLE-HEAD-2', SETTLE: 'APOSTILLE-SETTLE-2', RESERVE: 'APOSTILLE-RESERVE-1', NOTARY: 'APOSTILLE-NOTARY-1',
  COSIGN: 'APOSTILLE-COSIGN-2', BATCH: 'APOSTILLE-BATCH-2', MEASURE: 'APOSTILLE-MEASURE-1',
};
export const FLAG = { STREAMED: 1, SALTED: 2, PUBLISHED: 4, GRADE_SHIFT: 3, GRADE_MASK: 0b11000, UPSTREAM_ERROR: 32, EXEMPT: 64, X402: 128 };
export const gradeOf = flags => (flags & FLAG.GRADE_MASK) >> FLAG.GRADE_SHIFT; // 0 B, 1 A, 2 A+
export const GRADE_NAME = ['B', 'A', 'A+'];

const FIELDS = [
  ['version', 'u8'], ['notary', 'pk'], ['batch_seq', 'u64'], ['leaf_index', 'u32'], ['provider_id', 'u16'], ['endpoint_id', 'u16'],
  ['model_requested', 'str64'], ['model_reported', 'str64'], ['request_commit', 'b32'], ['response_commit', 'b32'],
  ['usage_in', 'u32'], ['usage_out', 'u32'], ['provider_request_id_hash', 'b32'], ['tls_spki_hash', 'b32'],
  ['after_blockhash', 'b32'], ['after_slot', 'u64'], ['t_start_ms', 'u64'], ['t_end_ms', 'u64'], ['tab', 'pk'], ['flags', 'u16'],
];
export const RECEIPT_FIELDS = FIELDS.map(f => f[0]);

/** borsh(Receipt). Byte fields take Uint8Array; u64 take bigint|number|decimal string. */
export function encodeReceipt(r) {
  const parts = [];
  for (const [k, t] of FIELDS) {
    const v = r[k];
    if (v === undefined || v === null) throw new Error(`receipt field ${k} missing`);
    const range = (max) => { const n = BigInt(v); if (n < 0n || n > max) throw new Error(`${k} out of range`); return n; };
    switch (t) {
      case 'u8': parts.push(u8(range(0xffn))); break;
      case 'u16': parts.push(u16le(range(0xffffn))); break;
      case 'u32': parts.push(u32le(range(0xffffffffn))); break;
      case 'u64': parts.push(u64le(range(0xffffffffffffffffn))); break;
      case 'pk': case 'b32': if (v.length !== 32) throw new Error(`${k} must be 32 bytes`); parts.push(Uint8Array.from(v)); break;
      case 'str64': { const b = typeof v === 'string' ? enc.encode(v) : v; if (b.length > 64) throw new Error(`${k} over 64 bytes`); parts.push(u8(b.length), b); break; }
    }
  }
  return concat(...parts);
}

/** strict decode: the whole buffer must be one receipt */
export function decodeReceipt(b) {
  const dv = new DataView(b.buffer, b.byteOffset, b.byteLength);
  let o = 0;
  const need = n => { if (o + n > b.length) throw new Error('receipt truncated'); };
  const r = {};
  for (const [k, t] of FIELDS) {
    switch (t) {
      case 'u8': need(1); r[k] = b[o]; o += 1; break;
      case 'u16': need(2); r[k] = dv.getUint16(o, true); o += 2; break;
      case 'u32': need(4); r[k] = dv.getUint32(o, true); o += 4; break;
      case 'u64': need(8); r[k] = dv.getBigUint64(o, true); o += 8; break;
      case 'pk': case 'b32': need(32); r[k] = b.slice(o, o + 32); o += 32; break;
      case 'str64': { need(1); const n = b[o]; o += 1; if (n > 64) throw new Error(`${k} over 64 bytes`); need(n); r[k] = dec.decode(b.slice(o, o + n)); o += n; break; }
    }
  }
  if (o !== b.length) throw new Error(`receipt has ${b.length - o} trailing bytes`);
  if (r.version !== 1) throw new Error(`receipt version ${r.version}`);
  if (r.flags & 0xff00) throw new Error('reserved flag bits set');
  if (gradeOf(r.flags) > 2) throw new Error('grade 3 is reserved');
  return r;
}

export const leafOf = receiptBytes => sha256(Uint8Array.of(0), TAG.LEAF, receiptBytes);
/** promise (bytes.rs promise_msg, 167 B): APOSTILLE-PROMISE-2 ‖ program_id ‖ domain ‖ notary ‖ u64 seq ‖ u32 index ‖ leaf ‖ u64 issue_slot
    (A2-09: domain = Config.domain = the cluster's genesis hash) */
export const promiseMsg = (programId, domain, notary, seq, index, leaf, issueSlot) =>
  concat(enc.encode(TAG.PROMISE), programId, dom(domain), notary, u64le(seq), u32le(index), leaf, u64le(issueSlot));
export const verifyPromise = (programId, domain, notary, seq, index, leaf, issueSlot, sig) => edVerify32(notary, promiseMsg(programId, domain, notary, seq, index, leaf, issueSlot), sig);
/** reserve (bytes.rs reserve_msg, 131 B): APOSTILLE-RESERVE-1 ‖ program_id ‖ domain ‖ tab ‖ u64 generation ‖ u64 reserved (the notary's
    cumulative reservation of the tab's deposit, lamports; A2-04/A2-16) */
export const reserveMsg = ({ programId, domain, tab, generation, reserved }) =>
  concat(enc.encode(TAG.RESERVE), programId, dom(domain), tab, u64le(generation), u64le(reserved));
function dom(d) { if (!d || d.length !== 32) throw new Error('the cluster domain (32 bytes) is required'); return d; }

/** head (bytes.rs head_msg, 172 B): APOSTILLE-HEAD-2 ‖ program_id ‖ domain ‖ notary ‖ u64 seq ‖ u32 size ‖ root ‖ u64 first_after_slot ‖
    u64 last_after_slot; post_batch posts exactly a signed head */
export const headMsg = (programId, domain, notary, h) =>
  concat(enc.encode(TAG.HEAD), programId, dom(domain), notary, u64le(h.seq), u32le(h.size), h.root, u64le(h.first_after_slot), u64le(h.last_after_slot));
export const verifyHead = (programId, domain, notary, h) => edVerify32(notary, headMsg(programId, domain, notary, h), h.head_sig);
/** settle (bytes.rs settle_msg, 186 B): APOSTILLE-SETTLE-2 ‖ program_id ‖ domain ‖ tab ‖ u64 generation ‖ u64 paid ‖ u64 exempt ‖ u64 in ‖ u64 out ‖ meter_root */
export const settleMsg = ({ programId, domain, tab, generation, paid, exempt, tokensIn, tokensOut, meterRoot }) =>
  concat(enc.encode(TAG.SETTLE), programId, dom(domain), tab, u64le(generation), u64le(paid), u64le(exempt), u64le(tokensIn), u64le(tokensOut), meterRoot);

/** CONTRACT §7 (AP-16): the sample a witness proves it holds. seed = the SlotHashes hash of the oldest slot ≥ posted_slot +
    cosign_delay (stored in the cosign entry by the first cosign); index = u32_le(sha256("APOSTILLE-COSIGN-2" ‖ seed ‖ root ‖ witness)[0..4]) mod size */
export function sampleIndex(seed, root, witness, size) {
  if (!(size >= 1)) throw new Error('empty batch');
  const d = sha256(TAG.COSIGN, seed, root, witness);
  const v = (d[0] | (d[1] << 8) | (d[2] << 16) | (d[3] << 24)) >>> 0;
  return v % size;
}

/** CONTRACT §6 as the program folds it (bytes.rs batch_leaf, v2): sha256(0x00 ‖ "APOSTILLE-BATCH-2" ‖ u64 seq ‖ u32 size ‖ root ‖
    u64 posted_slot ‖ u8 cosigns ‖ signers_hash), frozen when the cosign window ends (fold_epoch waits for it) */
export const batchLeaf = (seq, size, root, postedSlot, cosigns, signersHash) => sha256(Uint8Array.of(0), TAG.BATCH, u64le(seq), u32le(size), root, u64le(postedSlot), u8(cosigns), signersHash);
/** the cosigner chain (FZ-04): h0 = 32 zero bytes, h(i+1) = sha256(h(i) ‖ witness) in cosign order */
export const signersNext = (h, witness) => sha256(h, witness);
export const signersHash = witnesses => witnesses.reduce((h, w) => signersNext(h, w), new Uint8Array(32));

/** CONTRACT §5 */
export const reportData = (programId, notary) => concat(sha256(TAG.NOTARY, programId, notary), new Uint8Array(32));
export const PLATFORM = { none: 0, tdx: 1, snp: 2 };
export function measurementDigest(platform, body) {
  const p = typeof platform === 'string' ? PLATFORM[platform] : platform;
  if (p === 1 && body.length !== 48 * 4 + 32) throw new Error('TDX measurement body is MRTD ‖ RTMR0..2 ‖ compose_hash (224 bytes)');
  if (p === 2 && body.length !== 48 + 32) throw new Error('SNP measurement body is MEASUREMENT ‖ HOST_DATA (80 bytes)');
  return sha256(TAG.MEASURE, Uint8Array.of(p), body);
}

/** a receipt as JSON for APIs: bytes hex, u64 decimal strings, keys base58 */
export function receiptView(r) {
  const o = {};
  for (const [k, t] of FIELDS) {
    const v = r[k];
    o[k] = t === 'pk' ? b58(v) : t === 'b32' ? Buffer.from(v).toString('hex') : typeof v === 'bigint' ? v.toString() : v;
  }
  o.grade = GRADE_NAME[gradeOf(r.flags)] ?? '?';
  return o;
}
export function receiptFromView(o) {
  const r = {};
  for (const [k, t] of FIELDS) {
    const v = o[k];
    r[k] = t === 'pk' ? fromB58(v, 32) : t === 'b32' ? Uint8Array.from(Buffer.from(v, 'hex')) : t === 'u64' ? BigInt(v) : v;
  }
  return r;
}
export { equal };
