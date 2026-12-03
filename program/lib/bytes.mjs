// The reference encoder of CONTRACT §0 and §3 in plain Node (no dependencies): the APOSTILLE-1 receipt, its leaf, the RFC 6962 /
// RFC 9162 Merkle tree and inclusion proofs, the promise and head messages, the batch leaf an epoch folds, the cosign sample index,
// the attestation report_data binding and the fee split. test/vectors.mjs writes test/vectors.json from it; the program's own Rust
// (programs/apostille/src/bytes.rs) is checked against the same vectors on chain by the suite.
import crypto from 'node:crypto';

export const TAGS = {
  leaf: 'APOSTILLE-1', promise: 'APOSTILLE-PROMISE-2', head: 'APOSTILLE-HEAD-2', notary: 'APOSTILLE-NOTARY-1',
  tab: 'APOSTILLE-TAB-2', cosign: 'APOSTILLE-COSIGN-2', batch: 'APOSTILLE-BATCH-2', settle: 'APOSTILLE-SETTLE-2', reserve: 'APOSTILLE-RESERVE-1',
};
export const MODEL_MAX = 64;
export const RECEIPT_FIXED = 277;
export const FLAGS = { streamed: 1, salted: 2, published: 4, upstream_error: 32, exempt: 64, x402: 128 };
export const gradeBits = g => (g & 3) << 3;

const B = x => Buffer.isBuffer(x) ? x : Buffer.from(x);
export const sha256 = (...parts) => { const h = crypto.createHash('sha256'); for (const p of parts) h.update(typeof p === 'string' ? Buffer.from(p, 'ascii') : B(p)); return h.digest(); };
const u8 = n => Buffer.from([n]);
const u16 = n => { const b = Buffer.alloc(2); b.writeUInt16LE(n); return b; };
const u32 = n => { const b = Buffer.alloc(4); b.writeUInt32LE(n >>> 0); return b; };
const u64 = n => { const b = Buffer.alloc(8); b.writeBigUInt64LE(BigInt(n)); return b; };
const h32 = (x, name) => { const b = typeof x === 'string' ? Buffer.from(x, 'hex') : B(x); if (b.length !== 32) throw Error(`${name}: 32 bytes`); return b; };
// pubkeys as 32 bytes: a Buffer/Uint8Array, a hex string, or anything with toBytes() / toBuffer() (web3 PublicKey)
const pk = (x, name) => x && typeof x.toBuffer === 'function' ? x.toBuffer() : h32(x, name);
const str = (s, name) => { const b = Buffer.from(s, 'utf8'); if (b.length > MODEL_MAX) throw Error(`${name}: at most ${MODEL_MAX} bytes`); return Buffer.concat([u8(b.length), b]); };

/* APOSTILLE-1 receipt: fixed order, little-endian, strings u8-length-prefixed (CONTRACT §3) */
export function encodeReceipt(r) {
  return Buffer.concat([
    u8(r.version ?? 1), pk(r.notary, 'notary'), u64(r.batch_seq), u32(r.leaf_index), u16(r.provider_id), u16(r.endpoint_id),
    str(r.model_requested, 'model_requested'), str(r.model_reported, 'model_reported'),
    h32(r.request_commit, 'request_commit'), h32(r.response_commit, 'response_commit'), u32(r.usage_in), u32(r.usage_out),
    h32(r.provider_request_id_hash, 'provider_request_id_hash'), h32(r.tls_spki_hash, 'tls_spki_hash'),
    h32(r.after_blockhash, 'after_blockhash'), u64(r.after_slot), u64(r.t_start_ms), u64(r.t_end_ms), pk(r.tab, 'tab'), u16(r.flags),
  ]);
}

export function decodeReceipt(buf) {
  const b = B(buf); let at = 0;
  const take = n => { if (at + n > b.length) throw Error('receipt: truncated'); const s = b.subarray(at, at + n); at += n; return s; };
  const rd = { u8: () => take(1)[0], u16: () => take(2).readUInt16LE(0), u32: () => take(4).readUInt32LE(0), u64: () => take(8).readBigUInt64LE(0), h: () => take(32).toString('hex'), s: () => { const n = take(1)[0]; if (n > MODEL_MAX) throw Error('receipt: model string too long'); return take(n).toString('utf8'); } };
  const r = {
    version: rd.u8(), notary: rd.h(), batch_seq: rd.u64(), leaf_index: rd.u32(), provider_id: rd.u16(), endpoint_id: rd.u16(),
    model_requested: rd.s(), model_reported: rd.s(), request_commit: rd.h(), response_commit: rd.h(), usage_in: rd.u32(), usage_out: rd.u32(),
    provider_request_id_hash: rd.h(), tls_spki_hash: rd.h(), after_blockhash: rd.h(), after_slot: rd.u64(), t_start_ms: rd.u64(), t_end_ms: rd.u64(),
    tab: rd.h(), flags: rd.u16(),
  };
  if (at !== b.length) throw Error('receipt: trailing bytes');
  if (r.version !== 1) throw Error('receipt: version');
  if (r.flags & 0xff00) throw Error('receipt: reserved flag bits');
  if (((r.flags >> 3) & 3) === 3) throw Error('receipt: grade');
  return r;
}

export const leafHash = receiptBytes => sha256(u8(0), TAGS.leaf, receiptBytes);
export const nodeHash = (l, r) => sha256(u8(1), l, r);
const split2 = n => { let k = 1; while (k * 2 < n) k *= 2; return k; };
/** RFC 6962 MTH over leaf hashes */
export function merkleRoot(leaves) {
  if (!leaves.length) throw Error('empty tree');
  if (leaves.length === 1) return B(leaves[0]);
  const k = split2(leaves.length);
  return nodeHash(merkleRoot(leaves.slice(0, k)), merkleRoot(leaves.slice(k)));
}
/** RFC 6962 PATH(m, D[n]): sibling hashes from the leaf up */
export function inclusionProof(m, leaves) {
  const n = leaves.length;
  if (!(Number.isInteger(m) && m >= 0 && m < n)) throw Error('inclusionProof: index out of range');
  if (n === 1) return [];
  const k = split2(n);
  return m < k ? [...inclusionProof(m, leaves.slice(0, k)), merkleRoot(leaves.slice(k))] : [...inclusionProof(m - k, leaves.slice(k)), merkleRoot(leaves.slice(0, k))];
}
/** RFC 9162 §2.1.3.2: the root a proof leads to, or null */
export function rootFromProof(index, size, leaf, proof) {
  if (!(Number.isInteger(Number(index)) && Number(index) >= 0 && Number(size) >= 1)) return null; // FZ-02: no negative index or empty tree
  let fn = BigInt(index), sn = BigInt(size) - 1n;
  if (BigInt(index) >= BigInt(size) || proof.length > 32) return null;
  let r = B(leaf);
  for (const p of proof) {
    if (sn === 0n) return null;
    if ((fn & 1n) === 1n || fn === sn) {
      r = nodeHash(p, r);
      if ((fn & 1n) === 0n) while ((fn & 1n) === 0n && fn !== 0n) { fn >>= 1n; sn >>= 1n; }
    } else r = nodeHash(r, p);
    fn >>= 1n; sn >>= 1n;
  }
  return sn === 0n ? r : null;
}

/* A2-09: `domain` = the cluster's genesis hash (32 bytes; Config.domain), right after the program id in every signed message */
/** 167 bytes: tag || program_id || domain || notary || u64 seq || u32 index || leaf || u64 issue_slot */
export const promiseMsg = (programId, domain, notary, seq, index, leaf, issueSlot) => Buffer.concat([Buffer.from(TAGS.promise), pk(programId, 'program'), h32(domain, 'domain'), pk(notary, 'notary'), u64(seq), u32(index), h32(leaf, 'leaf'), u64(issueSlot)]);
/** 172 bytes: tag || program_id || domain || notary || u64 seq || u32 size || root || u64 first_after_slot || u64 last_after_slot */
export const headMsg = (programId, domain, notary, seq, size, root, firstAfter, lastAfter) => Buffer.concat([Buffer.from(TAGS.head), pk(programId, 'program'), h32(domain, 'domain'), pk(notary, 'notary'), u64(seq), u32(size), h32(root, 'root'), u64(firstAfter), u64(lastAfter)]);
/** 186 bytes: tag || program_id || domain || tab || u64 generation (tab.opened_slot) || u64 paid || u64 exempt || u64 tokens_in || u64 tokens_out || meter_root */
/** 131 bytes: tag || program_id || domain || tab || u64 generation || u64 reserved (the notary's cumulative reservation, A2-04) */
export const reserveMsg = (programId, domain, tab, generation, reserved) => Buffer.concat([Buffer.from(TAGS.reserve), pk(programId, 'program'), h32(domain, 'domain'), pk(tab, 'tab'), u64(generation), u64(reserved)]);
export const settleMsg = (programId, domain, tab, generation, paid, exempt, tokensIn, tokensOut, meterRoot) => Buffer.concat([Buffer.from(TAGS.settle), pk(programId, 'program'), h32(domain, 'domain'), pk(tab, 'tab'), u64(generation), u64(paid), u64(exempt), u64(tokensIn), u64(tokensOut), h32(meterRoot, 'meter_root')]);
/** sha256(0x00 || "APOSTILLE-BATCH-2" || u64 seq || u32 size || root || u64 posted_slot || u8 cosigns || signers_hash) */
export const batchLeaf = (seq, size, root, postedSlot, cosigns, signersHash) => sha256(u8(0), TAGS.batch, u64(seq), u32(size), h32(root, 'root'), u64(postedSlot), u8(cosigns), h32(signersHash, 'signers_hash'));
/** the cosigner chain: h0 = 32 zero bytes, h(i+1) = sha256(h(i) || witness pubkey), in cosign order */
export const signersHash = witnesses => witnesses.reduce((h, w) => sha256(h, pk(w, 'witness')), Buffer.alloc(32));
/** AP-16: seed = SlotHashes hash of the oldest slot >= posted_slot + cosign_delay (the cosign entry keeps it from the first cosign) */
export const sampleIndex = (seed, root, witness, size) => sha256(TAGS.cosign, h32(seed, 'seed'), h32(root, 'root'), pk(witness, 'witness')).readUInt32LE(0) % size;
export const notaryReportData = (programId, notary) => sha256(TAGS.notary, pk(programId, 'program'), pk(notary, 'notary'));

/** CONTRACT §8, the reserve rule (A2-04, A2-19, FZ-17): may this notary raise its reservation by `add`? Returns null when it may, else
 *  the program's error name. All lamports as BigInt-able; `others` = Σ unspent of the other notaries; `mine` = this notary's unspent. */
export const RESERVE_MAX_CALLS = 500n;
export function reserveCheck({ deposit, settled, others, mine, add, fee, reservedToday, dailyCap }) {
  const B = BigInt, a = B(add);
  if (a <= 0n) return 'NothingToSettle';
  const free = B(deposit) - B(settled) - B(others) - B(mine);
  if (a > (free > 0n ? free : 0n)) return 'NoAllowance';
  if (B(mine) + a > RESERVE_MAX_CALLS * B(fee)) return 'NoAllowance';
  if (B(reservedToday) + a > B(dailyCap)) return 'OverDailyCap';
  return null;
}

/** CONTRACT §8: ops, witnesses, Fidelity Fund rounded down (u128 math), the treasury takes the rest */
export function feeSplit(amount, bps = { ops: 5500, witness: 1500, fidelity: 2000, treasury: 1000 }) {
  const a = BigInt(amount), f = x => (a * BigInt(x)) / 10000n;
  const ops = f(bps.ops), witness = f(bps.witness), fidelity = f(bps.fidelity);
  return { ops, witness, fidelity, treasury: a - ops - witness - fidelity };
}

/* Ed25519 from a 32-byte seed with node's crypto (deterministic signatures) */
const PKCS8 = Buffer.from('302e020100300506032b657004220420', 'hex');
export function keyFromSeed(seed) {
  const priv = crypto.createPrivateKey({ key: Buffer.concat([PKCS8, h32(seed, 'seed')]), format: 'der', type: 'pkcs8' });
  const pub = crypto.createPublicKey(priv).export({ format: 'der', type: 'spki' }).subarray(-32);
  return { publicKey: Buffer.from(pub), secretKey: Buffer.concat([h32(seed, 'seed'), pub]), sign: msg => crypto.sign(null, B(msg), priv) };
}
export function verifySig(pub, msg, sig) {
  const key = crypto.createPublicKey({ key: Buffer.concat([Buffer.from('302a300506032b6570032100', 'hex'), B(pub)]), format: 'der', type: 'spki' });
  return crypto.verify(null, B(msg), key, B(sig));
}
