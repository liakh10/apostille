/**
 * Commitments to what was asked and what came back (CONTRACT §4 is the gateway's: which fields are stripped per provider).
 * This module holds the parts every provider shares: RFC 8785 JSON Canonicalization (JCS) and the salted commit.
 */
import { concat, fromHex, sha256, toHex, utf8 } from "./bytes.js";

function jcsString(s: string): string {
  return JSON.stringify(s); // ES2019+ JSON.stringify escapes exactly as RFC 8785 §3.2.2.2 asks (lone surrogates as \u escapes)
}

function jcsNumber(n: number): string {
  if (!Number.isFinite(n)) throw new Error("JCS: NaN and Infinity are not JSON");
  return Object.is(n, -0) ? "0" : String(n); // ES Number::toString is the RFC 8785 §3.2.2.3 form
}

/** RFC 8785 serialisation of a parsed JSON value. Keys sort by UTF-16 code units (JS default sort). */
export function jcs(v: unknown): string {
  if (v === null) return "null";
  switch (typeof v) {
    case "boolean": return v ? "true" : "false";
    case "number": return jcsNumber(v);
    case "string": return jcsString(v);
    case "object": {
      if (Array.isArray(v)) return `[${v.map((x) => jcs(x === undefined ? null : x)).join(",")}]`;
      const keys = Object.keys(v as object).filter((k) => (v as any)[k] !== undefined).sort();
      return `{${keys.map((k) => `${jcsString(k)}:${jcs((v as any)[k])}`).join(",")}}`;
    }
  }
  throw new Error(`JCS: cannot serialise ${typeof v}`);
}

export function jcsBytes(v: unknown): Uint8Array {
  return utf8(jcs(v));
}

/** commit = sha256(salt ‖ canonical bytes). `canonical` may be bytes, a JSON string (re-canonicalised) or a parsed value. */
export async function commit(salt: Uint8Array | string, canonical: Uint8Array | string | object): Promise<string> {
  const s = typeof salt === "string" ? fromHex(salt) : salt;
  let body: Uint8Array;
  if (canonical instanceof Uint8Array) body = canonical;
  else if (typeof canonical === "string") body = jcsBytes(JSON.parse(canonical));
  else body = jcsBytes(canonical);
  return toHex(await sha256(concat(s, body)));
}

/** A fresh 32-byte salt (the gateway makes one per call and hands it only to the caller). */
export function newSalt(): string {
  const b = new Uint8Array(32);
  globalThis.crypto.getRandomValues(b);
  return toHex(b);
}
