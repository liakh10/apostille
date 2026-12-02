/**
 * CONTRACT §3: the APOSTILLE-1 receipt, its leaf, the promise and the signed head.
 * The field order lives in one table (RECEIPT_LAYOUT) so a contract change is a one-line edit plus new vectors.
 */
import { equalBytes } from "./bytes.js";
import { type AddressLike } from "./base58.js";
export declare const TAG_LEAF = "APOSTILLE-1";
export declare const TAG_PROMISE = "APOSTILLE-PROMISE-1";
export declare const TAG_HEAD = "APOSTILLE-HEAD-1";
export declare const TAG_TAB = "APOSTILLE-TAB-1";
export declare const TAG_EPOCH = "APOSTILLE-EPOCH-1";
export declare const TAG_COSIGN = "APOSTILLE-COSIGN-2";
export declare const TAG_NOTARY = "APOSTILLE-NOTARY-1";
export declare const TAG_BATCH = "APOSTILLE-BATCH-2";
export declare const TAG_SETTLE = "APOSTILLE-SETTLE-1";
export declare const EPOCH_BATCHES = 576;
export declare const MAX_MODEL_BYTES = 64;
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
export declare const RECEIPT_LAYOUT: readonly [keyof Receipt, Kind][];
export declare const PROVIDERS: Record<number, string>;
export declare const PROVIDER_IDS: Record<string, number>;
export declare const GRADES: readonly ["B", "A", "A+"];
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
export declare function decodeFlags(flags: number): Flags;
export declare function encodeFlags(f: Partial<Flags>): number;
/** borsh(Receipt) per RECEIPT_LAYOUT. Throws on any out-of-range field. */
export declare function encodeReceipt(r: Receipt): Uint8Array;
/** Decode borsh(Receipt). Rejects trailing bytes, invalid UTF-8 and over-long strings. */
export declare function decodeReceipt(b: Uint8Array): Receipt;
/** leaf = sha256(0x00 ‖ "APOSTILLE-1" ‖ borsh(Receipt)); this is also the RFC 9162 leaf hash in the batch tree. */
export declare function leafOf(receipt: Receipt | Uint8Array): Promise<Uint8Array>;
type U64 = string | number | bigint;
/**
 * Byte forms still being settled between program and gateway (BOARD 12-02). One switch each, flipped to whatever
 * program/test/vectors.json holds; sdk/test/vectors.test.mjs fails the moment the SDK and the vectors disagree.
 *   promise "short" (63 B):  "APOSTILLE-PROMISE-1" ‖ u64 seq ‖ u32 index ‖ leaf
 *   promise "bound" (135 B): "APOSTILLE-PROMISE-1" ‖ program_id ‖ notary ‖ u64 seq ‖ u32 index ‖ leaf ‖ u64 issue_slot (audit AP-01/AP-02)
 */
export declare const FORMS: {
    promise: "short" | "bound";
    headWithAfter: boolean;
};
/** The promise message a notary signs when it issues a receipt (the index is fixed at issuance). */
export declare function promiseMessage(programId: AddressLike, notary: AddressLike, batchSeq: U64, leafIndex: number, leaf: Uint8Array | string, issueSlot: U64): Uint8Array;
export declare function verifyPromise(args: {
    programId: AddressLike;
    notary: AddressLike;
    batchSeq: U64;
    leafIndex: number;
    leaf: Uint8Array | string;
    issueSlot: U64;
    signature: Uint8Array | string;
}): Promise<boolean>;
/**
 * The signed head. FORMS.headWithAfter selects the form while program and gateway settle it (BOARD 12-02):
 *   plain (124 B): "APOSTILLE-HEAD-1" ‖ program_id ‖ notary ‖ u64 seq ‖ u32 size ‖ root
 *   with after slots (140 B): … ‖ u64 first_after_slot ‖ u64 last_after_slot
 */
export declare function headMessage(programId: AddressLike, notary: AddressLike, batchSeq: U64, size: number, root: Uint8Array | string, firstAfterSlot?: U64, lastAfterSlot?: U64): Uint8Array;
export declare function verifyHead(args: {
    programId: AddressLike;
    notary: AddressLike;
    batchSeq: U64;
    size: number;
    root: Uint8Array | string;
    firstAfterSlot?: U64;
    lastAfterSlot?: U64;
    signature: Uint8Array | string;
}): Promise<boolean>;
/**
 * Cosign sample (audit AP-16, program f80f968): u32_le(sha256("APOSTILLE-COSIGN-2" ‖ seed ‖ root ‖ witness)[0..4]) mod size, where seed is
 * the SlotHashes hash of the oldest slot ≥ posted_slot + cosign_delay (so nobody knows the sample before the batch is posted).
 */
export declare function sampleIndex(seed: Uint8Array | string, root: Uint8Array | string, witness: AddressLike, size: number): Promise<number>;
/** report_data[0..32] of a notary's TDX quote / SNP report: sha256("APOSTILLE-NOTARY-1" ‖ program_id ‖ notary). */
export declare function notaryReportData(programId: AddressLike, notary: AddressLike): Promise<Uint8Array>;
/** sha256 of a model string (what verify returns as model_hash). */
export declare function modelHash(model: string): Promise<Uint8Array>;
/** CONTRACT §6 (verifier draft): epoch leaf = sha256(0x00 ‖ "APOSTILLE-EPOCH-1" ‖ u64 seq ‖ u32 size ‖ root); epoch n holds seq [n·576, n·576+576). */
export declare function epochLeaf(batchSeq: U64, size: number, root: Uint8Array | string): Promise<Uint8Array>;
/**
 * Program's batch leaf v2 (the leaf an Epoch folds; program 8774b38):
 * sha256(0x00 ‖ "APOSTILLE-BATCH-2" ‖ u64 seq ‖ u32 size ‖ root ‖ u64 posted_slot ‖ u8 cosigns ‖ signers_hash)
 */
export declare function batchLeaf(batchSeq: U64, size: number, root: Uint8Array | string, postedSlot: U64, cosigns: number, signersHash: Uint8Array | string): Promise<Uint8Array>;
/** The cosigner chain: signers_hash starts at 32 zero bytes, then h = sha256(h ‖ witness) per cosign in order. */
export declare function signersHash(witnesses: AddressLike[]): Promise<Uint8Array>;
/** The 154-byte settle message a notary signs: "APOSTILLE-SETTLE-1" ‖ program_id ‖ tab ‖ u64 generation, paid, exempt, tokens_in, tokens_out ‖ meter_root. */
export declare function settleMessage(programId: AddressLike, tab: AddressLike, generation: U64, paid: U64, exempt: U64, tokensIn: U64, tokensOut: U64, meterRoot: Uint8Array | string): Uint8Array;
/** Signatures travel as hex (128 chars) or base58 (Solana style). */
export declare function decodeSig(s: string): Uint8Array;
/** Human summary of a receipt's fixed facts (no network). */
export declare function describe(r: Receipt): {
    provider: string;
    model_requested: string;
    model_reported: string;
    grade: "B" | "A" | "A+" | "unknown";
    streamed: boolean;
    salted: boolean;
    published: boolean;
    upstream_error: boolean;
    exempt: boolean;
    x402: boolean;
    tokens: {
        in: number;
        out: number;
    };
    after_slot: string;
    tab: string | null;
};
export { equalBytes };
