import { type AddressLike } from "./base58.js";
import { type DomainLike } from "./receipt.js";
export declare const TOKEN_LEN: number;
export declare function tabTokenMessage(programId: AddressLike, domain: DomainLike, tab: AddressLike, sessionPublicKey: AddressLike, expiresSlot: bigint | number | string): Uint8Array;
export declare function makeTabToken(args: {
    programId: AddressLike;
    domain: DomainLike;
    tab: AddressLike;
    expiresSlot: bigint | number | string;
    sessionSecretKey: Uint8Array;
}): Promise<string>;
export interface ParsedTabToken {
    tab: string;
    sessionPublicKey: string;
    expiresSlot: string;
    signature: Uint8Array;
}
export declare function parseTabToken(token: string): ParsedTabToken;
/**
 * Check a token's own signature (and expiry when a slot is given). Pass `sessionKeyHash` (from the Tab account) to also check
 * that the embedded session key is the tab's.
 */
export declare function verifyTabToken(token: string, opts: {
    programId: AddressLike;
    domain: DomainLike;
    currentSlot?: bigint | number;
    sessionKeyHash?: string;
}): Promise<{
    ok: boolean;
    reason?: string;
    tab?: string;
    sessionPublicKey?: string;
    expiresSlot?: string;
}>;
/** session_key_hash stored in the Tab account: sha256(session public key). */
export declare function sessionKeyHash(sessionPublicKey: AddressLike): Promise<string>;
/** A fresh session key (32-byte seed) and its public key. Keep the seed local; it only signs tab tokens. */
export declare function newSessionKey(): Promise<{
    seed: Uint8Array;
    publicKey: string;
}>;
