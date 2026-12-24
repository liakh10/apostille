/**
 * The second, hash-based signature on a receipt: SLH-DSA-SHA2-128s (FIPS 205) over "APOSTILLE-PQ-1" ‖ promise message.
 * This SDK does not implement SLH-DSA. In Node it uses OpenSSL 3.5+ (node:crypto when this Node carries it, else the `openssl`
 * binary). A browser has none, so a page passes its own `pqVerify`. With no implementation the check fails, it is never skipped.
 */
import { concat, fromBase64, fromHex, utf8 } from "./bytes.js";
import { promiseMessage, type DomainLike } from "./receipt.js";
import type { AddressLike } from "./base58.js";

export const PQ_ALG = "SLH-DSA-SHA2-128s";
export const TAG_PQ = "APOSTILLE-PQ-1";
export const PQ_SIG_BYTES = 7856;
export const PQ_KEY_BYTES = 32;
export type PqVerify = (key: Uint8Array, message: Uint8Array, signature: Uint8Array) => boolean | Promise<boolean>;

export function pqMessage(a: { programId: AddressLike; domain: DomainLike; notary: AddressLike; batchSeq: bigint | number | string; leafIndex: number; leaf: Uint8Array | string; issueSlot: bigint | number | string }): Uint8Array {
  return concat(utf8(TAG_PQ), promiseMessage(a.programId, a.domain, a.notary, a.batchSeq, a.leafIndex, a.leaf, a.issueSlot));
}

/** The pinned public key: 64 hex characters (or 32 bytes). */
export function pqKeyBytes(k: Uint8Array | string): Uint8Array {
  const b = typeof k === "string" ? fromHex(k.trim()) : k;
  if (b.length !== PQ_KEY_BYTES) throw new Error(`the post-quantum key must be ${PQ_KEY_BYTES} bytes`);
  return b;
}
export function pqSigBytes(s: string): Uint8Array {
  const b = fromBase64(s);
  if (b.length !== PQ_SIG_BYTES) throw new Error(`the post-quantum signature must be ${PQ_SIG_BYTES} bytes, got ${b.length}`);
  return b;
}

const SPKI = "3030300b0609608648016503040314032100";
const builtin = (n: string): any => (globalThis as any).process?.getBuiltinModule?.(n);

/** SLH-DSA through OpenSSL. Throws when this runtime has no implementation. */
export const nodePqVerify: PqVerify = (key, message, signature) => {
  const crypto = builtin("node:crypto");
  const none = new Error(`no ${PQ_ALG} in this runtime (it needs Node on OpenSSL 3.5+, an openssl 3.5+ binary, or a pqVerify option)`);
  if (!crypto) throw none;
  const spki = concat(fromHex(SPKI), key);
  let pub: any = null;
  try {
    pub = crypto.createPublicKey({ key: spki, format: "der", type: "spki" });
  } catch {
    pub = null;
  }
  if (pub) return crypto.verify(null, message, pub, signature);
  const fs = builtin("node:fs"), os = builtin("node:os"), path = builtin("node:path"), cp = builtin("node:child_process");
  const bin = (globalThis as any).process.env.APOSTILLE_OPENSSL || "openssl";
  const has = cp.spawnSync(bin, ["list", "-signature-algorithms"], { encoding: "utf8" });
  if (has.status !== 0 || !/SLH-DSA-SHA2-128s/i.test(has.stdout)) throw none;
  const d = fs.mkdtempSync(path.join(os.tmpdir(), "ap-pq-"));
  try {
    const f = (n: string, b: Uint8Array) => (fs.writeFileSync(path.join(d, n), b), path.join(d, n));
    const r = cp.spawnSync(bin, ["pkeyutl", "-verify", "-rawin", "-pubin", "-keyform", "DER", "-inkey", f("k", spki), "-in", f("m", message), "-sigfile", f("s", signature)], { encoding: "utf8" });
    return r.status === 0;
  } finally {
    fs.rmSync(d, { recursive: true, force: true });
  }
};
