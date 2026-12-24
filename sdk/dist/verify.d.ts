import { type PqVerify } from "./pq.js";
import { describe, type Grade, type Receipt } from "./receipt.js";
export declare const BUNDLE_FORMAT = "apostille-bundle-1";
/**
 * The receipt view (CONTRACT §10): what `GET /v1/receipts/:id` and the gateway's `GET /r/:id` return, what the CLI and MCP verify.
 * Bytes are lowercase hex, pubkeys base58, u64 decimal strings.
 */
export interface Bundle {
    format?: string;
    id?: string;
    program_id?: string;
    /** the cluster domain (genesis hash, base58 or hex) the promise and head sign (A2-09) */
    domain?: string;
    grade?: string;
    status?: "promised" | "batched" | "witnessed" | "faulted";
    provider?: string;
    endpoint?: string;
    receipt: Receipt;
    /** borsh(Receipt), base64. When present it must encode to the same bytes as `receipt`. */
    receipt_bytes?: string;
    leaf?: string;
    promise_sig: string;
    /** the second, hash-based signature over the same promise (base64), and its algorithm */
    pq_sig?: string | null;
    pq_alg?: string;
    /** the notary's slot when the leaf became final; signed in the promise (AP-02) */
    issue_slot?: string | number;
    batch?: {
        seq: string;
        size: number;
        root: string;
        first_after_slot?: string;
        last_after_slot?: string;
        head_sig?: string;
        slot?: number | string;
        tx?: string;
        cosigns?: {
            witness: string;
            slot: number | string;
        }[];
        quorum?: number;
    } | null;
    proof?: {
        index: number;
        size: number;
        path: string[];
    } | null;
    epoch?: {
        n: string;
        root: string;
        index: number;
        size: number;
        path: string[];
        posted_slot?: string | number;
        cosigns?: number;
        signers_hash?: string;
    } | null;
    /** opt-in plaintext: the salt and the canonical request/response, so anyone can recompute both commits */
    published?: Reveal | null;
}
export interface Reveal {
    salt: string;
    /** canonical request: bytes as base64 under `request_b64`, or a JSON value (canonicalised with JCS) */
    request?: unknown;
    request_b64?: string;
    response?: unknown;
    response_b64?: string;
}
export interface Check {
    name: string;
    ok: boolean;
    detail?: string;
}
export type Level = "invalid" | "promised" | "included" | "epoch";
export interface VerifyResult {
    ok: boolean;
    level: Level;
    /** audit AP-04: offline the grade is only what the notary wrote ("claimed"); "unverified" until a chain check reads the Notary account */
    grade: Grade | "unverified" | "unknown";
    claimed_grade: Grade | "unknown";
    leaf: string;
    checks: Check[];
    summary: ReturnType<typeof describe> | null;
}
/**
 * Verify a bundle offline:
 *  1. the receipt encodes (and, if given, `receipt_bytes` decode to the same receipt),
 *  2. the leaf is sha256(0x00 ‖ "APOSTILLE-1" ‖ borsh(receipt)),
 *  3. the notary's promise signature over (seq, index, leaf), twice: Ed25519 and SLH-DSA-SHA2-128s. The second one is checked against
 *     a key the caller pins (`pqKey`, or APOSTILLE_PQ_PUB in Node), never against a key the bundle brings. A receipt with either
 *     signature wrong or missing is invalid, and so is one the caller cannot check,
 *  4. if a batch is given: the RFC 9162 inclusion proof at `leaf_index` against the batch root, and the notary's signed head,
 *  5. if an epoch proof is given: the batch root's inclusion in the epoch root,
 *  6. if a reveal is given (or passed in opts): the salted request/response commits.
 * The result's `level` says how far it got; `ok` is false if any check that ran failed.
 */
/**
 * Accept the gateway's `GET /r/:id` view as well as the API's ReceiptView: `{id, notary, grade, seq, index, leaf, promise_sig,
 * receipt_hex, receipt, status, head{seq,size,root,first_after_slot,last_after_slot,head_sig}|null, proof}`. The receipt fields are
 * re-decoded from `receipt_hex`, so nothing in the view's JSON is trusted.
 */
export declare function toBundle(view: any, programId?: string, domain?: string): Bundle;
export declare function verifyBundle(bundle: Bundle, opts?: {
    programId?: string;
    domain?: string;
    reveal?: Reveal;
    expectRoot?: string;
    registeredGrade?: Grade;
    pqKey?: Uint8Array | string;
    pqVerify?: PqVerify;
}): Promise<VerifyResult>;
