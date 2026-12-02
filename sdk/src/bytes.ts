/** Byte helpers shared by every module. No dependencies: WebCrypto only. */

const enc = new TextEncoder();

export function utf8(s: string): Uint8Array {
  return enc.encode(s);
}

export function concat(...parts: Uint8Array[]): Uint8Array {
  let n = 0;
  for (const p of parts) n += p.length;
  const out = new Uint8Array(n);
  let o = 0;
  for (const p of parts) {
    out.set(p, o);
    o += p.length;
  }
  return out;
}

const HEX = Array.from({ length: 256 }, (_, i) => i.toString(16).padStart(2, "0"));
const NodeBuffer: any = (globalThis as any).Buffer;

export function toHex(b: Uint8Array): string {
  if (NodeBuffer) return NodeBuffer.from(b.buffer, b.byteOffset, b.byteLength).toString("hex");
  let s = "";
  for (let i = 0; i < b.length; i++) s += HEX[b[i]];
  return s;
}

/** base64 to bytes: Buffer in Node (fast), atob in browsers */
export function fromBase64(s: string): Uint8Array {
  if (NodeBuffer) {
    const b = NodeBuffer.from(s, "base64");
    return new Uint8Array(b.buffer, b.byteOffset, b.byteLength);
  }
  const bin = atob(s);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

export function fromHex(h: string): Uint8Array {
  const s = h.startsWith("0x") ? h.slice(2) : h;
  if (s.length % 2 !== 0 || !/^[0-9a-fA-F]*$/.test(s)) throw new Error("invalid hex");
  const out = new Uint8Array(s.length / 2);
  for (let i = 0; i < out.length; i++) out[i] = parseInt(s.slice(i * 2, i * 2 + 2), 16);
  return out;
}

export function equalBytes(a: Uint8Array, b: Uint8Array): boolean {
  if (a.length !== b.length) return false;
  let d = 0;
  for (let i = 0; i < a.length; i++) d |= a[i] ^ b[i];
  return d === 0;
}

export function u64le(v: bigint | number): Uint8Array {
  const out = new Uint8Array(8);
  new DataView(out.buffer).setBigUint64(0, BigInt(v), true);
  return out;
}

function subtle(): SubtleCrypto {
  const c = (globalThis as { crypto?: Crypto }).crypto;
  if (!c?.subtle) throw new Error("WebCrypto (globalThis.crypto.subtle) is required: Node 20+ or a modern browser");
  return c.subtle;
}

/** SHA-256 of the concatenation of the parts. */
export async function sha256(...parts: (Uint8Array | string)[]): Promise<Uint8Array> {
  const data = concat(...parts.map((p) => (typeof p === "string" ? utf8(p) : p)));
  return new Uint8Array(await subtle().digest("SHA-256", data as BufferSource));
}

/** Ed25519 signature check through WebCrypto (Node 20+, Chrome 137+, Safari 17+, Firefox 129+). */
export async function ed25519Verify(publicKey: Uint8Array, message: Uint8Array, signature: Uint8Array): Promise<boolean> {
  if (publicKey.length !== 32 || signature.length !== 64) return false;
  try {
    const key = await subtle().importKey("raw", publicKey as BufferSource, { name: "Ed25519" }, false, ["verify"]);
    return await subtle().verify({ name: "Ed25519" }, key, signature as BufferSource, message as BufferSource);
  } catch {
    return false; // a key that is not a curve point never verifies
  }
}

export function u32le(v: number): Uint8Array {
  const out = new Uint8Array(4);
  new DataView(out.buffer).setUint32(0, v >>> 0, true);
  return out;
}

export function u16le(v: number): Uint8Array {
  const out = new Uint8Array(2);
  new DataView(out.buffer).setUint16(0, v & 0xffff, true);
  return out;
}

export function toBase64(b: Uint8Array): string {
  if (NodeBuffer) return NodeBuffer.from(b.buffer, b.byteOffset, b.byteLength).toString("base64");
  let s = "";
  for (let i = 0; i < b.length; i++) s += String.fromCharCode(b[i]);
  return btoa(s);
}

export function toBase64Url(b: Uint8Array): string {
  return toBase64(b).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

export function fromBase64Url(s: string): Uint8Array {
  if (!/^[A-Za-z0-9_-]*$/.test(s)) throw new Error("invalid base64url");
  const pad = s.length % 4 === 0 ? "" : "=".repeat(4 - (s.length % 4));
  return fromBase64(s.replace(/-/g, "+").replace(/_/g, "/") + pad);
}

const PKCS8_ED25519 = fromHex("302e020100300506032b657004220420");

/**
 * Ed25519 signature with a 32-byte seed or a 64-byte Solana secret key (seed ‖ pubkey), through WebCrypto.
 * Used for tab tokens and feed registrations; never sends the key anywhere.
 */
export async function ed25519Sign(secretKey: Uint8Array, message: Uint8Array): Promise<Uint8Array> {
  if (secretKey.length !== 32 && secretKey.length !== 64) throw new Error("an ed25519 secret key is 32 or 64 bytes");
  const key = await subtle().importKey("pkcs8", concat(PKCS8_ED25519, secretKey.subarray(0, 32)) as BufferSource, { name: "Ed25519" }, false, ["sign"]);
  return new Uint8Array(await subtle().sign({ name: "Ed25519" }, key, message as BufferSource));
}

/** The public key of a 32-byte seed (or of a 64-byte secret key, checked against its stored half). */
export async function ed25519PublicKey(secretKey: Uint8Array): Promise<Uint8Array> {
  const key = await subtle().importKey("pkcs8", concat(PKCS8_ED25519, secretKey.subarray(0, 32)) as BufferSource, { name: "Ed25519" }, true, ["sign"]);
  const jwk = await subtle().exportKey("jwk", key);
  const pub = fromBase64Url(String(jwk.x));
  if (secretKey.length === 64 && !equalBytes(pub, secretKey.subarray(32))) throw new Error("secret key halves do not match");
  return pub;
}
