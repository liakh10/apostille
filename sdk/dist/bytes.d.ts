/** Byte helpers shared by every module. No dependencies: WebCrypto only. */
export declare function utf8(s: string): Uint8Array;
export declare function concat(...parts: Uint8Array[]): Uint8Array;
export declare function toHex(b: Uint8Array): string;
/** base64 to bytes: Buffer in Node (fast), atob in browsers */
export declare function fromBase64(s: string): Uint8Array;
export declare function fromHex(h: string): Uint8Array;
export declare function equalBytes(a: Uint8Array, b: Uint8Array): boolean;
export declare function u64le(v: bigint | number): Uint8Array;
/** SHA-256 of the concatenation of the parts. */
export declare function sha256(...parts: (Uint8Array | string)[]): Promise<Uint8Array>;
/** Ed25519 signature check through WebCrypto (Node 20+, Chrome 137+, Safari 17+, Firefox 129+). */
export declare function ed25519Verify(publicKey: Uint8Array, message: Uint8Array, signature: Uint8Array): Promise<boolean>;
export declare function u32le(v: number): Uint8Array;
export declare function u16le(v: number): Uint8Array;
export declare function toBase64(b: Uint8Array): string;
export declare function toBase64Url(b: Uint8Array): string;
export declare function fromBase64Url(s: string): Uint8Array;
/**
 * Ed25519 signature with a 32-byte seed or a 64-byte Solana secret key (seed ‖ pubkey), through WebCrypto.
 * Used for tab tokens and feed registrations; never sends the key anywhere.
 */
export declare function ed25519Sign(secretKey: Uint8Array, message: Uint8Array): Promise<Uint8Array>;
/** The public key of a 32-byte seed (or of a 64-byte secret key, checked against its stored half). */
export declare function ed25519PublicKey(secretKey: Uint8Array): Promise<Uint8Array>;
