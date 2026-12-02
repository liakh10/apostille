/** RFC 8785 serialisation of a parsed JSON value. Keys sort by UTF-16 code units (JS default sort). */
export declare function jcs(v: unknown): string;
export declare function jcsBytes(v: unknown): Uint8Array;
/**
 * Strict JSON (gateway §4 and audit AP-08): refuses duplicate keys, integers beyond ±(2^53 − 1), non-finite numbers and lone
 * surrogates, so two bodies a provider would read differently can never share one commit.
 */
export declare function parseStrictJson(text: string): unknown;
export declare const TAG_REQ = "APOSTILLE-REQ-1";
export declare const TAG_RESP = "APOSTILLE-RESP-1";
export declare const SALT_LEN = 32;
/**
 * Untagged commit = sha256(salt[32] ‖ canonical bytes). `canonical` may be bytes (taken as they are), a JSON string (parsed
 * strictly, then JCS) or a parsed value (JCS).
 */
export declare function commit(salt: Uint8Array | string, canonical: Uint8Array | string | object): Promise<string>;
/** Domain-separated commits (audit AP-09b): sha256("APOSTILLE-REQ-1" ‖ salt[32] ‖ canonical_request), same with "APOSTILLE-RESP-1". */
export declare function requestCommit(salt: Uint8Array | string, canonical: Uint8Array | string | object): Promise<string>;
export declare function responseCommit(salt: Uint8Array | string, canonical: Uint8Array | string | object): Promise<string>;
/** A fresh 32-byte salt (the gateway makes one per call and hands it only to the caller). */
export declare function newSalt(): string;
