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
export declare const TAG_BATCH = "APOSTILLE-BATCH-1";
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
/** The 63-byte message a notary signs when it issues a receipt (the index is fixed at issuance). */
export declare function promiseMessage(batchSeq: string | number | bigint, leafIndex: number, leaf: Uint8Array | string): Uint8Array;
export declare function verifyPromise(args: {
    notary: AddressLike;
    batchSeq: string | number | bigint;
    leafIndex: number;
    leaf: Uint8Array | string;
    signature: Uint8Array | string;
}): Promise<boolean>;
type U64 = string | number | bigint;
/** "APOSTILLE-HEAD-1" ‖ program_id ‖ notary ‖ u64 seq ‖ u32 size ‖ root ‖ u64 first_after_slot ‖ u64 last_after_slot (every post_batch arg is signed). */
export declare function headMessage(programId: AddressLike, notary: AddressLike, batchSeq: U64, size: number, root: Uint8Array | string, firstAfterSlot: U64, lastAfterSlot: U64): Uint8Array;
export declare function verifyHead(args: {
    programId: AddressLike;
    notary: AddressLike;
    batchSeq: U64;
    size: number;
    root: Uint8Array | string;
    firstAfterSlot: U64;
    lastAfterSlot: U64;
    signature: Uint8Array | string;
}): Promise<boolean>;
/** CONTRACT §6 (verifier draft): epoch leaf = sha256(0x00 ‖ "APOSTILLE-EPOCH-1" ‖ u64 seq ‖ u32 size ‖ root); epoch n holds seq [n·576, n·576+576). */
export declare function epochLeaf(batchSeq: U64, size: number, root: Uint8Array | string): Promise<Uint8Array>;
/**
 * Program's batch leaf (program/src/bytes.rs, the leaf an Epoch folds; audit AP-25 prefers it):
 * sha256(0x00 ‖ "APOSTILLE-BATCH-1" ‖ u64 seq ‖ u32 size ‖ root ‖ u64 posted_slot ‖ u8 cosigns)
 */
export declare function batchLeaf(batchSeq: U64, size: number, root: Uint8Array | string, postedSlot: U64, cosigns: number): Promise<Uint8Array>;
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
