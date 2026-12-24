import { type DomainLike } from "./receipt.js";
import type { AddressLike } from "./base58.js";
export declare const PQ_ALG = "SLH-DSA-SHA2-128s";
export declare const TAG_PQ = "APOSTILLE-PQ-1";
export declare const PQ_SIG_BYTES = 7856;
export declare const PQ_KEY_BYTES = 32;
export type PqVerify = (key: Uint8Array, message: Uint8Array, signature: Uint8Array) => boolean | Promise<boolean>;
export declare function pqMessage(a: {
    programId: AddressLike;
    domain: DomainLike;
    notary: AddressLike;
    batchSeq: bigint | number | string;
    leafIndex: number;
    leaf: Uint8Array | string;
    issueSlot: bigint | number | string;
}): Uint8Array;
/** The pinned public key: 64 hex characters (or 32 bytes). */
export declare function pqKeyBytes(k: Uint8Array | string): Uint8Array;
export declare function pqSigBytes(s: string): Uint8Array;
/** SLH-DSA through OpenSSL. Throws when this runtime has no implementation. */
export declare const nodePqVerify: PqVerify;
