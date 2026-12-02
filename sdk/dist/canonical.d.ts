/** RFC 8785 serialisation of a parsed JSON value. Keys sort by UTF-16 code units (JS default sort). */
export declare function jcs(v: unknown): string;
export declare function jcsBytes(v: unknown): Uint8Array;
/** commit = sha256(salt ‖ canonical bytes). `canonical` may be bytes, a JSON string (re-canonicalised) or a parsed value. */
export declare function commit(salt: Uint8Array | string, canonical: Uint8Array | string | object): Promise<string>;
/** A fresh 32-byte salt (the gateway makes one per call and hands it only to the caller). */
export declare function newSalt(): string;
