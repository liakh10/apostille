// Builds openapi.json (OpenAPI 3.1). Run: node api/v1/openapi.build.mjs. A test checks it covers every route in _core.js.
import fs from "node:fs";
import { API_VERSION } from "./_core.js";

const hex32 = { type: "string", pattern: "^[0-9a-f]{64}$" };
const b58 = { type: "string", pattern: "^[1-9A-HJ-NP-Za-km-z]{32,44}$" };
const u64 = { type: "string", pattern: "^[0-9]{1,20}$", description: "u64 as a decimal string" };
const ref = (n) => ({ $ref: `#/components/schemas/${n}` });
const ok = (schema, description = "OK") => ({ description, content: { "application/json": { schema } } });
const err = { description: "Error", content: { "application/json": { schema: ref("Error") } } };
const q = (name, schema, description) => ({ name, in: "query", required: false, schema, description });
const p = (name, schema, description) => ({ name, in: "path", required: true, schema, description });
const limit = (max, def) => q("limit", { type: "integer", minimum: 1, maximum: max, default: def });

const schemas = {
  Error: { type: "object", required: ["error"], properties: { error: { type: "object", required: ["code", "message"], properties: { code: { type: "string" }, message: { type: "string" } } } } },
  Receipt: {
    type: "object",
    description: "CONTRACT §3 APOSTILLE-1 fields in borsh order.",
    required: ["version", "notary", "batch_seq", "leaf_index", "provider_id", "endpoint_id", "model_requested", "model_reported", "request_commit", "response_commit", "usage_in", "usage_out", "provider_request_id_hash", "tls_spki_hash", "after_blockhash", "after_slot", "t_start_ms", "t_end_ms", "tab", "flags"],
    properties: {
      version: { type: "integer", const: 1 }, notary: b58, batch_seq: u64, leaf_index: { type: "integer", minimum: 0 },
      provider_id: { type: "integer", description: "1 anthropic, 2 openai, 3 google, 4 xai, 5 openrouter" },
      endpoint_id: { type: "integer", description: "1 anthropic.messages, 2 openai.chat.completions, 3 openai.responses, 4 google.generateContent" },
      model_requested: { type: "string", maxLength: 64 }, model_reported: { type: "string", maxLength: 64 },
      request_commit: hex32, response_commit: hex32, usage_in: { type: "integer" }, usage_out: { type: "integer" },
      provider_request_id_hash: hex32, tls_spki_hash: hex32, after_blockhash: hex32, after_slot: u64, t_start_ms: u64, t_end_ms: u64,
      tab: { ...b58, description: "11111111111111111111111111111111 when none (x402 or anonymous)" },
      flags: { type: "integer", description: "bit0 streamed, bit1 salted, bit2 published, bits3-4 grade (0 B, 1 A, 2 A+), bit5 upstream_error, bit6 exempt, bit7 x402" },
    },
  },
  Cosign: { type: "object", properties: { witness: b58, slot: { type: "integer" } } },
  BatchRef: {
    type: "object",
    properties: {
      notary: b58, seq: u64, size: { type: "integer" }, root: hex32, first_after_slot: u64, last_after_slot: u64,
      head_sig: { type: "string", description: "ed25519 over APOSTILLE-HEAD-2 ‖ program_id ‖ domain ‖ notary ‖ u64 seq ‖ u32 size ‖ root ‖ u64 first_after_slot ‖ u64 last_after_slot (hex; CONTRACT §3)" },
      slot: { type: ["integer", "null"], description: "slot of the post_batch transaction; null until it lands" }, tx: { type: ["string", "null"] },
      cosigns: { type: "array", items: ref("Cosign") }, quorum: { type: "integer" },
    },
  },
  Proof: { type: ["object", "null"], properties: { index: { type: "integer" }, size: { type: "integer" }, path: { type: "array", items: hex32 } } },
  Published: { type: ["object", "null"], description: "Opt-in plaintext: the salt and the canonical request/response objects (CONTRACT §4).", properties: { salt: hex32, request: {}, response: {} } },
  ReceiptView: {
    type: "object",
    description: "apostille-bundle-1: everything needed to verify offline with the Apostille SDK verifyBundle().",
    required: ["format", "id", "grade", "status", "receipt", "leaf", "promise_sig", "pq_alg", "pq_sig", "issue_slot"],
    properties: {
      format: { type: "string", const: "apostille-bundle-1" }, id: { type: "string" }, program_id: { type: ["string", "null"] },
      domain: { type: ["string", "null"], description: "the cluster genesis hash (base58) every promise and head signs (A2-09)" },
      grade: { type: "string", enum: ["A", "B", "A+", "unknown"] },
      status: { type: "string", enum: ["promised", "batched", "witnessed", "faulted"] },
      provider: { type: "string" }, endpoint: { type: "string" }, receipt: ref("Receipt"),
      receipt_bytes: { type: "string", contentEncoding: "base64" }, leaf: hex32,
      pq_alg: { type: "string", enum: ["SLH-DSA-SHA2-128s"] },
      pq_sig: { type: ["string", "null"], description: "base64, 7,856 bytes: SLH-DSA-SHA2-128s (FIPS 205) over APOSTILLE-PQ-1 ‖ the same promise message. A receipt without it does not verify." },
      promise_sig: { type: "string", description: "ed25519 over APOSTILLE-PROMISE-2 ‖ program_id ‖ domain ‖ notary ‖ u64 seq ‖ u32 index ‖ leaf ‖ u64 issue_slot (hex)" },
      issue_slot: { ...u64, description: "the notary's slot when the leaf became final (signed in the promise)" },
      batch: ref("BatchRef"), proof: ref("Proof"),
      epoch: { type: ["object", "null"], properties: { n: u64, root: hex32, index: { type: "integer" }, size: { type: "integer" }, path: { type: "array", items: hex32 } } },
      published: ref("Published"),
    },
  },
  Stats: {
    type: "object",
    properties: Object.fromEntries(["calls_paid", "calls_exempt", "tokens_in", "tokens_out", "calls_logged", "batches", "witnesses_active", "fidelity_lamports", "verify_programs", "tabs_open", "faults", "slot"].map((k) => [k, { type: "integer" }]).concat([["last_batch", { type: ["object", "null"] }]])),
  },
  CensusRow: { type: "object", properties: { provider: { type: "string" }, model_reported: { type: "string" }, calls: { type: "integer" }, tokens_in: { type: "integer" }, tokens_out: { type: "integer" } } },
  Feed: { type: "object", properties: { tab: b58, name: { type: "string" }, url: { type: ["string", "null"] }, owner: { type: ["string", "null"] }, slot: { type: ["integer", "null"] }, calls: { type: "integer" } } },
};

const paths = {
  "/v1": { get: { operationId: "index", summary: "API index", responses: { 200: ok({ type: "object" }) } } },
  "/v1/stats": { get: { operationId: "stats", summary: "Live counters (cached 5 s)", responses: { 200: ok(ref("Stats")) } } },
  "/v1/receipts": {
    get: {
      operationId: "listReceipts", summary: "The Register: newest receipts first (no proofs; fetch one for its proof)",
      parameters: [limit(100, 20), q("before", { type: "string" }, "cursor: the `next` of the previous page"), q("provider", { type: "string" }), q("model", { type: "string" }), q("tab", b58), q("notary", b58)],
      responses: { 200: ok({ type: "object", properties: { items: { type: "array", items: ref("ReceiptView") }, next: { type: ["string", "null"] } } }), 400: err },
    },
  },
  "/v1/receipts/{id}": {
    get: { operationId: "getReceipt", summary: "One receipt with its proof (by Apostille-Id or leaf hex)", parameters: [p("id", { type: "string" })], responses: { 200: ok(ref("ReceiptView")), 404: err } },
  },
  "/v1/proof/{id}": {
    get: { operationId: "getProof", summary: "Only the proof parts of a receipt", parameters: [p("id", { type: "string" })], responses: { 200: ok({ type: "object", properties: { id: { type: "string" }, leaf: hex32, batch: ref("BatchRef"), proof: ref("Proof"), status: { type: "string" } } }), 404: err } },
  },
  "/v1/census": {
    get: {
      operationId: "census", summary: "Model census: which exact models answered, by provider",
      parameters: [q("window", { type: "string", enum: ["day", "week", "all"], default: "day" }, "a day is 216,000 slots"), q("provider", { type: "string" })],
      responses: { 200: ok({ type: "object", properties: { window: { type: "string" }, from_slot: { type: "integer" }, to_slot: { type: "integer" }, rows: { type: "array", items: ref("CensusRow") } } }), 400: err },
    },
  },
  "/v1/batches": { get: { operationId: "listBatches", summary: "Newest batches", parameters: [limit(100, 20), q("notary", b58)], responses: { 200: ok({ type: "object", properties: { items: { type: "array", items: ref("BatchRef") } } }) } } },
  "/v1/batches/{notary}/{seq}": { get: { operationId: "getBatch", summary: "One batch with its leaves", parameters: [p("notary", b58), p("seq", u64)], responses: { 200: ok(ref("BatchRef")), 404: err } } },
  "/v1/notaries": { get: { operationId: "listNotaries", summary: "Notaries and their grade and status", responses: { 200: ok({ type: "object", properties: { items: { type: "array", items: { type: "object" } } } }) } } },
  "/v1/witnesses": { get: { operationId: "listWitnesses", summary: "Witnesses and their cosigns", responses: { 200: ok({ type: "object", properties: { items: { type: "array", items: { type: "object" } } } }) } } },
  "/v1/programs": { get: { operationId: "listPrograms", summary: "Programs that called verify by CPI", responses: { 200: ok({ type: "object", properties: { items: { type: "array", items: { type: "object" } } } }) } } },
  "/v1/tabs/{address}": { get: { operationId: "getTab", summary: "A tab: deposit, settled, remaining, caps, per-notary reservations (reserves: remaining, held, unreserved, meters[]), usage in the log", parameters: [p("address", b58)], responses: { 200: ok({ type: "object" }), 400: err, 404: err } } },
  "/v1/pq/verify": {
    post: {
      operationId: "verifyPqSignature",
      summary: "Check one SLH-DSA-SHA2-128s signature (FIPS 205) with OpenSSL, for browsers, which have no SLH-DSA. Build the message from the receipt yourself and send the key you pinned. ok is null when this server cannot check.",
      requestBody: { required: true, content: { "application/json": { schema: { type: "object", required: ["key", "message", "signature"], properties: { key: { type: "string", description: "base64, 32 bytes" }, message: { type: "string", description: "base64, at most 512 bytes" }, signature: { type: "string", description: "base64, 7,856 bytes" } } } } } },
      responses: { 200: { description: "Checked", content: { "application/json": { schema: { type: "object", required: ["alg", "ok"], properties: { alg: { type: "string" }, ok: { type: ["boolean", "null"] }, detail: { type: "string" } } } } } } },
    },
  },
  "/v1/feeds": {
    get: { operationId: "listFeeds", summary: "Sealed agents and apps that registered their feed", parameters: [limit(200, 50)], responses: { 200: ok({ type: "object", properties: { items: { type: "array", items: ref("Feed") } } }) } },
    post: {
      operationId: "registerFeed", summary: "Register (or update) your feed on the sealed-agents wall; proven by your tab token",
      parameters: [{ name: "Apostille-Tab", in: "header", required: true, schema: { type: "string" }, description: "a tab token (CONTRACT §8)" }],
      requestBody: { required: true, content: { "application/json": { schema: { type: "object", required: ["name"], properties: { name: { type: "string", maxLength: 48 }, url: { type: "string", format: "uri", maxLength: 200 } } } } } },
      responses: { 200: ok(ref("Feed")), 400: err, 401: err, 404: err },
    },
  },
  "/v1/status": { get: { operationId: "status", summary: "Component health", responses: { 200: ok({ type: "object" }) } } },
  "/v1/openapi.json": { get: { operationId: "openapi", summary: "This document", responses: { 200: ok({ type: "object" }) } } },
};

const doc = {
  openapi: "3.1.0",
  info: {
    title: "Post-Quantum Apostille API",
    version: API_VERSION,
    summary: "Receipts for AI calls, anchored on Solana.",
    description: "Read-only public API over the Apostille log and the on-chain indexer (one write: POST /v1/feeds). Every receipt verifies offline with the Apostille SDK; nothing here needs to be trusted. Rate limits: 120 requests per minute per IP; responses carry cache-control.",
    license: { name: "Apache-2.0", identifier: "Apache-2.0" },
  },
  servers: [{ url: "/", description: "this deployment" }, { url: "http://127.0.0.1:5892", description: "local stack" }],
  paths,
  components: { schemas },
};
fs.writeFileSync(new URL("./openapi.json", import.meta.url), JSON.stringify(doc, null, 1) + "\n");
console.log(`openapi.json: ${Object.keys(paths).length} paths`);
