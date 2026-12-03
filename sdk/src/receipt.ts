/**
 * CONTRACT §3: the APOSTILLE-1 receipt, its leaf, the promise and the signed head.
 * The field order lives in one table (RECEIPT_LAYOUT) so a contract change is a one-line edit plus new vectors.
 */
import { concat, ed25519Verify, equalBytes, fromHex, sha256, toHex, u16le, u32le, u64le, utf8 } from "./bytes.js";
import { decodeBase58, encodeBase58, toAddressBytes, type AddressLike } from "./base58.js";

export const TAG_LEAF = "APOSTILLE-1";
export const TAG_PROMISE = "APOSTILLE-PROMISE-2";
export const TAG_HEAD = "APOSTILLE-HEAD-2";
export const TAG_TAB = "APOSTILLE-TAB-2";
export const TAG_EPOCH = "APOSTILLE-EPOCH-1";
export const TAG_COSIGN = "APOSTILLE-COSIGN-2";
export const TAG_NOTARY = "APOSTILLE-NOTARY-1";
export const TAG_BATCH = "APOSTILLE-BATCH-2";
export const TAG_SETTLE = "APOSTILLE-SETTLE-2";
export const TAG_RESERVE = "APOSTILLE-RESERVE-1";
export const EPOCH_BATCHES = 576;
export const MAX_MODEL_BYTES = 64;

/** The decoded receipt. Bytes are lowercase hex, pubkeys base58, u64 as decimal strings (JSON-safe). */
export interface Receipt {
  version: number;
  notary: string;
  batch_seq: string;
  leaf_index: number;
  provider_id: number;
  endpoint_id: number;
  model_requested: string;
  model_reported: string;
  request_commit: string;
  response_commit: string;
  usage_in: number;
  usage_out: number;
  provider_request_id_hash: string;
  tls_spki_hash: string;
  after_blockhash: string;
  after_slot: string;
  t_start_ms: string;
  t_end_ms: string;
  tab: string;
  flags: number;
}

type Kind = "u8" | "u16" | "u32" | "u64" | "pubkey" | "hash" | "str64";

/** CONTRACT §3 field order. Edit here (and only here) when the program agent fixes the layout. */
export const RECEIPT_LAYOUT: readonly [keyof Receipt, Kind][] = [
  ["version", "u8"],
  ["notary", "pubkey"],
  ["batch_seq", "u64"],
  ["leaf_index", "u32"],
  ["provider_id", "u16"],
  ["endpoint_id", "u16"],
  ["model_requested", "str64"],
  ["model_reported", "str64"],
  ["request_commit", "hash"],
  ["response_commit", "hash"],
  ["usage_in", "u32"],
  ["usage_out", "u32"],
  ["provider_request_id_hash", "hash"],
  ["tls_spki_hash", "hash"],
  ["after_blockhash", "hash"],
  ["after_slot", "u64"],
  ["t_start_ms", "u64"],
  ["t_end_ms", "u64"],
  ["tab", "pubkey"],
  ["flags", "u16"],
];

export const PROVIDERS: Record<number, string> = { 1: "anthropic", 2: "openai", 3: "google", 4: "xai", 5: "openrouter" };
export const PROVIDER_IDS: Record<string, number> = Object.fromEntries(Object.entries(PROVIDERS).map(([k, v]) => [v, Number(k)]));
export const GRADES = ["B", "A", "A+"] as const;
export type Grade = (typeof GRADES)[number];

export interface Flags {
  streamed: boolean;
  salted: boolean;
  published: boolean;
  grade: Grade | "unknown";
  upstream_error: boolean;
  exempt: boolean;
  x402: boolean;
}

export function decodeFlags(flags: number): Flags {
  const g = (flags >> 3) & 0b11;
  return {
    streamed: (flags & 1) !== 0,
    salted: (flags & 2) !== 0,
    published: (flags & 4) !== 0,
    grade: GRADES[g] ?? "unknown",
    upstream_error: (flags & 32) !== 0,
    exempt: (flags & 64) !== 0,
    x402: (flags & 128) !== 0,
  };
}

export function encodeFlags(f: Partial<Flags>): number {
  const g = f.grade && f.grade !== "unknown" ? GRADES.indexOf(f.grade) : 0;
  return (f.streamed ? 1 : 0) | (f.salted ? 2 : 0) | (f.published ? 4 : 0) | ((g & 3) << 3) | (f.upstream_error ? 32 : 0) | (f.exempt ? 64 : 0) | (f.x402 ? 128 : 0);
}

const ZERO32 = "11111111111111111111111111111111";

function hex32(v: string | Uint8Array, field: string): Uint8Array {
  const b = typeof v === "string" ? fromHex(v) : v;
  if (b.length !== 32) throw new Error(`${field}: expected 32 bytes, got ${b.length}`);
  return b;
}

function u64(v: string | number | bigint, field: string): Uint8Array {
  const x = BigInt(v);
  if (x < 0n || x >= 1n << 64n) throw new Error(`${field}: out of u64 range`);
  return u64le(x);
}

function uint(v: number, bits: number, field: string): number {
  if (!Number.isInteger(v) || v < 0 || v >= 2 ** bits) throw new Error(`${field}: out of u${bits} range`);
  return v;
}

/** borsh(Receipt) per RECEIPT_LAYOUT. Throws on any out-of-range field. */
export function encodeReceipt(r: Receipt): Uint8Array {
  const parts: Uint8Array[] = [];
  for (const [name, kind] of RECEIPT_LAYOUT) {
    const v: any = (r as any)[name];
    if (v === undefined || v === null) throw new Error(`receipt.${name} is missing`);
    switch (kind) {
      case "u8": parts.push(Uint8Array.of(uint(v, 8, name))); break;
      case "u16": parts.push(u16le(uint(v, 16, name))); break;
      case "u32": parts.push(u32le(uint(v, 32, name))); break;
      case "u64": parts.push(u64(v, name)); break;
      case "pubkey": parts.push(toAddressBytes(v || ZERO32)); break;
      case "hash": parts.push(hex32(v, name)); break;
      case "str64": {
        const s = utf8(String(v));
        if (s.length > MAX_MODEL_BYTES) throw new Error(`${name}: at most ${MAX_MODEL_BYTES} bytes`);
        parts.push(Uint8Array.of(s.length), s);
        break;
      }
    }
  }
  return concat(...parts);
}

/** Decode borsh(Receipt). Rejects trailing bytes, invalid UTF-8 and over-long strings. */
export function decodeReceipt(b: Uint8Array): Receipt {
  const dv = new DataView(b.buffer, b.byteOffset, b.byteLength);
  let o = 0;
  const need = (n: number) => {
    if (o + n > b.length) throw new Error("receipt bytes too short");
  };
  const out: any = {};
  for (const [name, kind] of RECEIPT_LAYOUT) {
    switch (kind) {
      case "u8": need(1); out[name] = b[o]; o += 1; break;
      case "u16": need(2); out[name] = dv.getUint16(o, true); o += 2; break;
      case "u32": need(4); out[name] = dv.getUint32(o, true); o += 4; break;
      case "u64": need(8); out[name] = dv.getBigUint64(o, true).toString(); o += 8; break;
      case "pubkey": need(32); out[name] = encodeBase58(b.subarray(o, o + 32)); o += 32; break;
      case "hash": need(32); out[name] = toHex(b.subarray(o, o + 32)); o += 32; break;
      case "str64": {
        need(1);
        const n = b[o];
        o += 1;
        if (n > MAX_MODEL_BYTES) throw new Error(`${name}: longer than ${MAX_MODEL_BYTES} bytes`);
        need(n);
        out[name] = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(b.subarray(o, o + n)); // ignoreBOM keeps a leading U+FEFF (fuzz FZ-01)
        o += n;
        break;
      }
    }
  }
  if (o !== b.length) throw new Error(`receipt has ${b.length - o} trailing bytes`);
  if (out.flags & 0xff00) throw new Error("receipt flags: bits 8-15 are reserved and zero in version 1");
  if (((out.flags >> 3) & 3) === 3) throw new Error("receipt flags: grade 3 is not defined");
  return out as Receipt;
}

/** leaf = sha256(0x00 ‖ "APOSTILLE-1" ‖ borsh(Receipt)); this is also the RFC 9162 leaf hash in the batch tree. */
export function leafOf(receipt: Receipt | Uint8Array): Promise<Uint8Array> {
  const bytes = receipt instanceof Uint8Array ? receipt : encodeReceipt(receipt);
  return sha256(Uint8Array.of(0), utf8(TAG_LEAF), bytes);
}

type U64 = string | number | bigint;

/**
 * The cluster domain (audit2 A2-09, program e50e888): Config.domain = the cluster's genesis hash. Promise, head, settle and tab token
 * all sign it after the program id, so a devnet or localnet signature never counts on mainnet. Base58 (as the RPC gives it) or hex.
 */
export const MAINNET_DOMAIN = "5eykt4UsFv8P8NJdTREpY1vzqKqZKvdpKuc147dw2N9d";
export type DomainLike = AddressLike;
export function domainBytes(d: DomainLike): Uint8Array {
  if (typeof d === "string" && /^[0-9a-fA-F]{64}$/.test(d)) return fromHex(d);
  return toAddressBytes(d);
}

/** promise (167 B) = "APOSTILLE-PROMISE-2" ‖ program_id ‖ domain ‖ notary ‖ u64 seq ‖ u32 index ‖ leaf ‖ u64 issue_slot */
export function promiseMessage(programId: AddressLike, domain: DomainLike, notary: AddressLike, batchSeq: U64, leafIndex: number, leaf: Uint8Array | string, issueSlot: U64): Uint8Array {
  return concat(utf8(TAG_PROMISE), toAddressBytes(programId), domainBytes(domain), toAddressBytes(notary), u64le(BigInt(batchSeq)), u32le(leafIndex), hex32(leaf, "leaf"), u64le(BigInt(issueSlot)));
}

export function verifyPromise(args: { programId: AddressLike; domain: DomainLike; notary: AddressLike; batchSeq: U64; leafIndex: number; leaf: Uint8Array | string; issueSlot: U64; signature: Uint8Array | string }): Promise<boolean> {
  const sig = typeof args.signature === "string" ? decodeSig(args.signature) : args.signature;
  return ed25519Verify(toAddressBytes(args.notary), promiseMessage(args.programId, args.domain, args.notary, args.batchSeq, args.leafIndex, args.leaf, args.issueSlot), sig);
}

/** head (172 B) = "APOSTILLE-HEAD-2" ‖ program_id ‖ domain ‖ notary ‖ u64 seq ‖ u32 size ‖ root ‖ u64 first_after_slot ‖ u64 last_after_slot */
export function headMessage(programId: AddressLike, domain: DomainLike, notary: AddressLike, batchSeq: U64, size: number, root: Uint8Array | string, firstAfterSlot: U64, lastAfterSlot: U64): Uint8Array {
  if (firstAfterSlot === undefined || lastAfterSlot === undefined) throw new Error("head: first/last after slots are part of the signed head");
  return concat(utf8(TAG_HEAD), toAddressBytes(programId), domainBytes(domain), toAddressBytes(notary), u64le(BigInt(batchSeq)), u32le(size), hex32(root, "root"), u64le(BigInt(firstAfterSlot)), u64le(BigInt(lastAfterSlot)));
}

export function verifyHead(args: { programId: AddressLike; domain: DomainLike; notary: AddressLike; batchSeq: U64; size: number; root: Uint8Array | string; firstAfterSlot: U64; lastAfterSlot: U64; signature: Uint8Array | string }): Promise<boolean> {
  const sig = typeof args.signature === "string" ? decodeSig(args.signature) : args.signature;
  return ed25519Verify(toAddressBytes(args.notary), headMessage(args.programId, args.domain, args.notary, args.batchSeq, args.size, args.root, args.firstAfterSlot, args.lastAfterSlot), sig);
}

/**
 * Cosign sample (audit AP-16, program f80f968): u32_le(sha256("APOSTILLE-COSIGN-2" ‖ seed ‖ root ‖ witness)[0..4]) mod size, where seed is
 * the SlotHashes hash of the oldest slot ≥ posted_slot + cosign_delay (so nobody knows the sample before the batch is posted).
 */
export async function sampleIndex(seed: Uint8Array | string, root: Uint8Array | string, witness: AddressLike, size: number): Promise<number> {
  const h = await sha256(utf8(TAG_COSIGN), hex32(seed, "seed"), hex32(root, "root"), toAddressBytes(witness));
  return new DataView(h.buffer, h.byteOffset, 4).getUint32(0, true) % size;
}

/** report_data[0..32] of a notary's TDX quote / SNP report: sha256("APOSTILLE-NOTARY-1" ‖ program_id ‖ notary). */
export function notaryReportData(programId: AddressLike, notary: AddressLike): Promise<Uint8Array> {
  return sha256(utf8(TAG_NOTARY), toAddressBytes(programId), toAddressBytes(notary));
}

/** sha256 of a model string (what verify returns as model_hash). */
export function modelHash(model: string): Promise<Uint8Array> {
  return sha256(utf8(model));
}

/** CONTRACT §6 (verifier draft): epoch leaf = sha256(0x00 ‖ "APOSTILLE-EPOCH-1" ‖ u64 seq ‖ u32 size ‖ root); epoch n holds seq [n·576, n·576+576). */
export function epochLeaf(batchSeq: U64, size: number, root: Uint8Array | string): Promise<Uint8Array> {
  return sha256(Uint8Array.of(0), utf8(TAG_EPOCH), u64le(BigInt(batchSeq)), u32le(size), hex32(root, "root"));
}

/**
 * Program's batch leaf v2 (the leaf an Epoch folds; program 8774b38):
 * sha256(0x00 ‖ "APOSTILLE-BATCH-2" ‖ u64 seq ‖ u32 size ‖ root ‖ u64 posted_slot ‖ u8 cosigns ‖ signers_hash)
 */
export function batchLeaf(batchSeq: U64, size: number, root: Uint8Array | string, postedSlot: U64, cosigns: number, signersHash: Uint8Array | string): Promise<Uint8Array> {
  return sha256(Uint8Array.of(0), utf8(TAG_BATCH), u64le(BigInt(batchSeq)), u32le(size), hex32(root, "root"), u64le(BigInt(postedSlot)), Uint8Array.of(cosigns & 0xff), hex32(signersHash, "signers_hash"));
}

/** The cosigner chain: signers_hash starts at 32 zero bytes, then h = sha256(h ‖ witness) per cosign in order. */
export async function signersHash(witnesses: AddressLike[]): Promise<Uint8Array> {
  let h: Uint8Array = new Uint8Array(32);
  for (const w of witnesses) h = await sha256(h, toAddressBytes(w));
  return h;
}

/** The 186-byte settle message a notary signs: "APOSTILLE-SETTLE-2" ‖ program_id ‖ domain ‖ tab ‖ u64 generation, paid, exempt, tokens_in, tokens_out ‖ meter_root. */
export function settleMessage(programId: AddressLike, domain: DomainLike, tab: AddressLike, generation: U64, paid: U64, exempt: U64, tokensIn: U64, tokensOut: U64, meterRoot: Uint8Array | string): Uint8Array {
  return concat(utf8(TAG_SETTLE), toAddressBytes(programId), domainBytes(domain), toAddressBytes(tab), ...[generation, paid, exempt, tokensIn, tokensOut].map((v) => u64le(BigInt(v))), hex32(meterRoot, "meter_root"));
}

/**
 * The 131-byte reserve message a notary signs (audit2 A2-04/A2-16, program b1af25d): its cumulative reservation of a tab's deposit.
 * "APOSTILLE-RESERVE-1" ‖ program_id ‖ domain ‖ tab ‖ u64 tab generation (Tab.opened_slot) ‖ u64 reserved
 */
export function reserveMessage(programId: AddressLike, domain: DomainLike, tab: AddressLike, generation: U64, reserved: U64): Uint8Array {
  return concat(utf8(TAG_RESERVE), toAddressBytes(programId), domainBytes(domain), toAddressBytes(tab), u64le(BigInt(generation)), u64le(BigInt(reserved)));
}

/** Signatures travel as hex (128 chars) or base58 (Solana style). */
export function decodeSig(s: string): Uint8Array {
  if (/^[0-9a-fA-F]{128}$/.test(s)) return fromHex(s);
  const b = decodeBase58(s);
  if (b.length !== 64) throw new Error("a signature is 64 bytes");
  return b;
}

/** Human summary of a receipt's fixed facts (no network). */
export function describe(r: Receipt) {
  const f = decodeFlags(r.flags);
  return {
    provider: PROVIDERS[r.provider_id] ?? `provider#${r.provider_id}`,
    model_requested: r.model_requested,
    model_reported: r.model_reported,
    grade: f.grade,
    streamed: f.streamed,
    salted: f.salted,
    published: f.published,
    upstream_error: f.upstream_error,
    exempt: f.exempt,
    x402: f.x402,
    tokens: { in: r.usage_in, out: r.usage_out },
    after_slot: r.after_slot,
    tab: r.tab === ZERO32 ? null : r.tab,
  };
}

export { equalBytes };
