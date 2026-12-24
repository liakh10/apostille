/**
 * Offline verification of a receipt bundle (CONTRACT §10). No network: every check here runs on the bytes in hand.
 * Chain checks (the batch root is the one on chain, the notary is active, witness count) live in chain.ts.
 */
import { fromBase64, toBase64, toHex, equalBytes, fromHex } from "./bytes.js";
import { nodePqVerify, PQ_ALG, pqKeyBytes, pqMessage, pqSigBytes, type PqVerify } from "./pq.js";
import { requestCommit, responseCommit } from "./canonical.js";
import { verifyInclusion } from "./merkle.js";
import { decodeFlags, domainBytes, batchLeaf, decodeReceipt, describe, encodeReceipt, epochLeaf, EPOCH_BATCHES, leafOf, verifyHead, verifyPromise, type Grade, type Receipt } from "./receipt.js";

export const BUNDLE_FORMAT = "apostille-bundle-1";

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
    cosigns?: { witness: string; slot: number | string }[];
    quorum?: number;
  } | null;
  proof?: { index: number; size: number; path: string[] } | null;
  epoch?: { n: string; root: string; index: number; size: number; path: string[]; posted_slot?: string | number; cosigns?: number; signers_hash?: string } | null;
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

function fail(checks: Check[], leaf = ""): VerifyResult {
  return { ok: false, level: "invalid", grade: "unknown", claimed_grade: "unknown", leaf, checks, summary: null };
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
export function toBundle(view: any, programId?: string, domain?: string): Bundle {
  if (!view || typeof view !== "object") throw new Error("not a receipt view");
  if (view.format === BUNDLE_FORMAT || (view.receipt && !view.receipt_hex)) return view as Bundle;
  if (typeof view.receipt_hex !== "string") throw new Error("not a receipt view: no receipt or receipt_hex");
  const bytes = fromHex(view.receipt_hex);
  const receipt = decodeReceipt(bytes);
  const h = view.head;
  return {
    format: BUNDLE_FORMAT,
    id: view.id,
    program_id: programId ?? view.program_id,
    domain: domain ?? view.domain,
    status: view.status === "closed" ? "promised" : view.status,
    receipt,
    receipt_bytes: toBase64(bytes),
    leaf: view.leaf,
    promise_sig: view.promise_sig,
    pq_sig: view.pq_sig,
    pq_alg: view.pq_alg,
    issue_slot: view.issue_slot !== undefined ? String(view.issue_slot) : undefined,
    batch: h ? { seq: String(h.seq), size: h.size, root: h.root, first_after_slot: h.first_after_slot !== undefined ? String(h.first_after_slot) : undefined, last_after_slot: h.last_after_slot !== undefined ? String(h.last_after_slot) : undefined, head_sig: h.head_sig } : null,
    proof: view.proof ?? null,
    published: view.published ?? null,
  };
}

export async function verifyBundle(bundle: Bundle, opts: { programId?: string; domain?: string; reveal?: Reveal; expectRoot?: string; registeredGrade?: Grade; pqKey?: Uint8Array | string; pqVerify?: PqVerify } = {}): Promise<VerifyResult> {
  const checks: Check[] = [];
  try {
    bundle = toBundle(bundle, opts.programId, opts.domain);
  } catch (e) {
    return fail([{ name: "format", ok: false, detail: (e as Error).message }]);
  }
  if (bundle.format && bundle.format !== BUNDLE_FORMAT) return fail([{ name: "format", ok: false, detail: `unknown format ${bundle.format}` }]);

  let bytes: Uint8Array;
  let r: Receipt;
  try {
    bytes = encodeReceipt(bundle.receipt);
    r = decodeReceipt(bytes);
    checks.push({ name: "receipt encodes", ok: true, detail: `${bytes.length} bytes` });
  } catch (e) {
    return fail([{ name: "receipt encodes", ok: false, detail: (e as Error).message }]);
  }
  if (r.version !== 1) return fail([...checks, { name: "version", ok: false, detail: `version ${r.version}, this SDK knows 1` }]);
  if (bundle.receipt_bytes) {
    const given = fromBase64(bundle.receipt_bytes);
    checks.push({ name: "receipt bytes match fields", ok: equalBytes(given, bytes) });
  }

  const leaf = await leafOf(bytes);
  const leafHex = toHex(leaf);
  if (bundle.leaf) checks.push({ name: "leaf hash", ok: bundle.leaf.toLowerCase() === leafHex, detail: leafHex });

  const programId = opts.programId ?? bundle.program_id;
  if (!programId) return fail([...checks, { name: "program id", ok: false, detail: "pass programId: promises and heads are bound to one deployment (AP-01)" }], leafHex);
  if (opts.programId && bundle.program_id && opts.programId !== bundle.program_id) checks.push({ name: "bundle is for the expected program", ok: false, detail: `${bundle.program_id} ≠ ${opts.programId}` });
  const domain = opts.domain ?? bundle.domain;
  if (!domain) return fail([...checks, { name: "cluster domain", ok: false, detail: "pass domain (the cluster genesis hash; MAINNET_DOMAIN for mainnet): promises and heads are bound to one cluster (A2-09)" }], leafHex);
  if (opts.domain && bundle.domain && toHex(domainBytes(opts.domain)) !== toHex(domainBytes(bundle.domain))) checks.push({ name: "bundle is for the expected cluster", ok: false, detail: `${bundle.domain} ≠ ${opts.domain}` });
  if (bundle.issue_slot === undefined || bundle.issue_slot === null) return fail([...checks, { name: "promise signature", ok: false, detail: "no issue_slot in the bundle" }], leafHex);
  let promiseOk = false;
  try {
    promiseOk = await verifyPromise({ programId, domain, notary: r.notary, batchSeq: r.batch_seq, leafIndex: r.leaf_index, leaf, issueSlot: bundle.issue_slot, signature: bundle.promise_sig });
  } catch (e) {
    checks.push({ name: "promise signature", ok: false, detail: (e as Error).message });
  }
  if (!checks.some((c) => c.name === "promise signature")) checks.push({ name: "promise signature", ok: promiseOk, detail: `notary ${r.notary}, program ${programId}` });
  const pq: Check = { name: "post-quantum signature", ok: false };
  try {
    const pin = opts.pqKey ?? (globalThis as any).process?.env?.APOSTILLE_PQ_PUB;
    if (!bundle.pq_sig) pq.detail = `the receipt has no ${PQ_ALG} signature`;
    else if (bundle.pq_alg && bundle.pq_alg !== PQ_ALG) pq.detail = `unknown algorithm ${bundle.pq_alg}`;
    else if (!pin) pq.detail = "no key to check it with: pass pqKey (or set APOSTILLE_PQ_PUB), the notary's published post-quantum key";
    else {
      const msg = pqMessage({ programId, domain, notary: r.notary, batchSeq: r.batch_seq, leafIndex: r.leaf_index, leaf, issueSlot: bundle.issue_slot });
      pq.ok = (await (opts.pqVerify ?? nodePqVerify)(pqKeyBytes(pin), msg, pqSigBytes(bundle.pq_sig))) === true;
      pq.detail = pq.ok ? PQ_ALG : `${PQ_ALG}: wrong signature`;
    }
  } catch (e) {
    pq.detail = (e as Error).message;
  }
  checks.push(pq);
  checks.push({ name: "issued after the call started", ok: BigInt(bundle.issue_slot) >= BigInt(r.after_slot), detail: `after ${r.after_slot}, issued ${bundle.issue_slot}` });

  let level: Level = "promised";
  const b = bundle.batch;
  if (b && bundle.proof) {
    const p = bundle.proof;
    const sameBatch = BigInt(b.seq) === BigInt(r.batch_seq) && p.index === r.leaf_index && p.size === b.size;
    checks.push({ name: "proof is for this receipt's place", ok: sameBatch, detail: `seq ${b.seq}, index ${p.index} of ${p.size}` });
    const incl = await verifyInclusion({ leafHash: leaf, index: p.index, treeSize: p.size, path: p.path, rootHash: b.root });
    checks.push({ name: "inclusion in batch root", ok: incl, detail: b.root });
    if (opts.expectRoot) checks.push({ name: "batch root equals the expected root", ok: opts.expectRoot.toLowerCase() === b.root.toLowerCase() });
    if (b.head_sig) {
      let headOk = false;
      try {
        headOk = await verifyHead({ programId, domain, notary: r.notary, batchSeq: b.seq, size: b.size, root: b.root, firstAfterSlot: b.first_after_slot as string, lastAfterSlot: b.last_after_slot as string, signature: b.head_sig });
      } catch {
        headOk = false;
      }
      checks.push({ name: "notary's signed head", ok: headOk });
    }
    // audit AP-19: "included" needs an authenticated root: the notary's signed head, or a root the caller pinned (chain, own copy)
    const headChecked = checks.find((c) => c.name === "notary's signed head");
    const rootPinned = !!opts.expectRoot;
    if (!headChecked && !rootPinned) checks.push({ name: "batch root authenticated", ok: true, detail: "no signed head and no pinned root: the proof is consistent but the root is unauthenticated; level stays promised" });
    if (sameBatch && incl && (headChecked?.ok || rootPinned)) level = "included";
    if (bundle.epoch && level === "included") {
      const e = bundle.epoch;
      // the program folds batch leaves (seq, size, root, posted slot, frozen cosign count); the older draft folded epoch leaves
      const eleaf = e.posted_slot !== undefined && e.cosigns !== undefined && e.signers_hash ? await batchLeaf(b.seq, b.size, b.root, e.posted_slot, e.cosigns, e.signers_hash) : await epochLeaf(b.seq, b.size, b.root);
      const placeOk = BigInt(b.seq) === BigInt(e.n) * BigInt(EPOCH_BATCHES) + BigInt(e.index);
      const ok = placeOk && (await verifyInclusion({ leafHash: eleaf, index: e.index, treeSize: e.size, path: e.path, rootHash: e.root }));
      checks.push({ name: "batch in epoch root", ok, detail: `epoch ${e.n}, position ${e.index}` });
      if (ok) level = "epoch";
    }
  }

  const reveal = opts.reveal ?? bundle.published ?? null;
  if (reveal) {
    const salt = fromHex(reveal.salt);
    if (salt.length !== 32) checks.push({ name: "salt is 32 bytes", ok: false });
    const req = reveal.request_b64 !== undefined ? fromBase64(reveal.request_b64) : reveal.request;
    const res = reveal.response_b64 !== undefined ? fromBase64(reveal.response_b64) : reveal.response;
    const safe = async (f: () => Promise<string>) => {
      try {
        return await f();
      } catch {
        return null; // strict JSON refused (duplicate keys, unsafe integers): never matches
      }
    };
    if (req !== undefined) checks.push({ name: "request matches request_commit", ok: (await safe(() => requestCommit(salt, req as any))) === r.request_commit });
    if (res !== undefined) checks.push({ name: "response matches response_commit", ok: (await safe(() => responseCommit(salt, res as any))) === r.response_commit });
  }

  const claimed = decodeFlags(r.flags).grade;
  let grade: VerifyResult["grade"] = "unverified";
  if (opts.registeredGrade) {
    // the registered grade wins; a receipt claiming more than its notary's registration is a failed check
    const rank = (g: string) => ["B", "A", "A+"].indexOf(g);
    const over = claimed === "unknown" || rank(claimed) > rank(opts.registeredGrade);
    checks.push({ name: "claimed grade within the notary's registered grade", ok: !over, detail: `claimed ${claimed}, registered ${opts.registeredGrade}` });
    grade = opts.registeredGrade;
  }
  const allOk = checks.every((c) => c.ok);
  return { ok: allOk, level: allOk ? level : "invalid", grade, claimed_grade: claimed, leaf: leafHex, checks, summary: describe(r) };
}
