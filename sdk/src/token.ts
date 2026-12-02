/**
 * The tab token the gateway accepts in `Apostille-Tab: <token>` or the path form `/t/<token>/…` (CONTRACT §8, gateway draft 12-02):
 *   token = base64url(tab32 ‖ session_pubkey32 ‖ u64 expires_slot ‖ sig64)
 *   sig   = ed25519_sign(session_key, "APOSTILLE-TAB-2" ‖ program_id ‖ domain ‖ tab ‖ session_pubkey ‖ u64 expires_slot)
 * program_id + cluster domain are the audience (audit AP-17, A2-09): a token for one deployment or cluster is useless at another.
 * The gateway checks sha256(session_pubkey) == Tab.session_key_hash. The tab owner's wallet never signs per call.
 */
import { concat, ed25519PublicKey, ed25519Sign, ed25519Verify, fromBase64Url, sha256, toBase64Url, toHex, u64le, utf8 } from "./bytes.js";
import { encodeBase58, toAddressBytes, type AddressLike } from "./base58.js";
import { TAG_TAB, domainBytes, type DomainLike } from "./receipt.js";

export const TOKEN_LEN = 32 + 32 + 8 + 64;

export function tabTokenMessage(programId: AddressLike, domain: DomainLike, tab: AddressLike, sessionPublicKey: AddressLike, expiresSlot: bigint | number | string): Uint8Array {
  return concat(utf8(TAG_TAB), toAddressBytes(programId), domainBytes(domain), toAddressBytes(tab), toAddressBytes(sessionPublicKey), u64le(BigInt(expiresSlot)));
}

export async function makeTabToken(args: { programId: AddressLike; domain: DomainLike; tab: AddressLike; expiresSlot: bigint | number | string; sessionSecretKey: Uint8Array }): Promise<string> {
  if (!args.programId || !args.domain) throw new Error("makeTabToken: programId and domain (the audience) are required");
  const pub = await ed25519PublicKey(args.sessionSecretKey);
  const sig = await ed25519Sign(args.sessionSecretKey, tabTokenMessage(args.programId, args.domain, args.tab, pub, args.expiresSlot));
  return toBase64Url(concat(toAddressBytes(args.tab), pub, u64le(BigInt(args.expiresSlot)), sig));
}

export interface ParsedTabToken {
  tab: string;
  sessionPublicKey: string;
  expiresSlot: string;
  signature: Uint8Array;
}

export function parseTabToken(token: string): ParsedTabToken {
  const b = fromBase64Url(token.trim());
  if (b.length !== TOKEN_LEN) throw new Error(`a tab token is ${TOKEN_LEN} bytes, got ${b.length}`);
  const dv = new DataView(b.buffer, b.byteOffset, b.byteLength);
  return { tab: encodeBase58(b.subarray(0, 32)), sessionPublicKey: encodeBase58(b.subarray(32, 64)), expiresSlot: dv.getBigUint64(64, true).toString(), signature: b.slice(72) };
}

/**
 * Check a token's own signature (and expiry when a slot is given). Pass `sessionKeyHash` (from the Tab account) to also check
 * that the embedded session key is the tab's.
 */
export async function verifyTabToken(token: string, opts: { programId: AddressLike; domain: DomainLike; currentSlot?: bigint | number; sessionKeyHash?: string }): Promise<{ ok: boolean; reason?: string; tab?: string; sessionPublicKey?: string; expiresSlot?: string }> {
  let p: ParsedTabToken;
  try {
    p = parseTabToken(token);
  } catch (e) {
    return { ok: false, reason: (e as Error).message };
  }
  const base = { tab: p.tab, sessionPublicKey: p.sessionPublicKey, expiresSlot: p.expiresSlot };
  const ok = await ed25519Verify(toAddressBytes(p.sessionPublicKey), tabTokenMessage(opts.programId, opts.domain, p.tab, p.sessionPublicKey, p.expiresSlot), p.signature);
  if (!ok) return { ok: false, reason: "bad signature", ...base };
  if (opts.sessionKeyHash && (await sessionKeyHash(p.sessionPublicKey)) !== opts.sessionKeyHash.toLowerCase()) return { ok: false, reason: "session key is not this tab's", ...base };
  if (opts.currentSlot !== undefined && BigInt(opts.currentSlot) > BigInt(p.expiresSlot)) return { ok: false, reason: "expired", ...base };
  return { ok: true, ...base };
}

/** session_key_hash stored in the Tab account: sha256(session public key). */
export async function sessionKeyHash(sessionPublicKey: AddressLike): Promise<string> {
  return toHex(await sha256(toAddressBytes(sessionPublicKey)));
}

/** A fresh session key (32-byte seed) and its public key. Keep the seed local; it only signs tab tokens. */
export async function newSessionKey(): Promise<{ seed: Uint8Array; publicKey: string }> {
  const seed = new Uint8Array(32);
  globalThis.crypto.getRandomValues(seed);
  return { seed, publicKey: encodeBase58(await ed25519PublicKey(seed)) };
}
