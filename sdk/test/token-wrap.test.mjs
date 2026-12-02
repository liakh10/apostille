import { test } from "node:test";
import assert from "node:assert/strict";
import * as sdk from "../dist/index.js";

const PID = sdk.encodeBase58(new Uint8Array(32).fill(0xa9));
const PID2 = sdk.encodeBase58(new Uint8Array(32).fill(0xb2));
const DOM = sdk.MAINNET_DOMAIN;
const DOM2 = sdk.encodeBase58(new Uint8Array(32).fill(0xd0));

test("tab tokens: make, parse, verify, expire, reject forgeries", async () => {
  const s = await sdk.newSessionKey();
  const tab = sdk.encodeBase58(new Uint8Array(32).fill(3));
  const token = await sdk.makeTabToken({ programId: PID, domain: DOM, domain: DOM, tab, expiresSlot: 5000n, sessionSecretKey: s.seed });
  assert.match(token, /^[A-Za-z0-9_-]+$/);
  assert.equal(sdk.fromBase64Url(token).length, sdk.TOKEN_LEN);
  const p = sdk.parseTabToken(token);
  assert.equal(p.tab, tab);
  assert.equal(p.expiresSlot, "5000");
  assert.equal(p.sessionPublicKey, s.publicKey);
  const hash = await sdk.sessionKeyHash(s.publicKey);
  assert.match(hash, /^[0-9a-f]{64}$/);
  assert.deepEqual(await sdk.verifyTabToken(token, { programId: PID, domain: DOM, currentSlot: 4999, sessionKeyHash: hash }), { ok: true, tab, sessionPublicKey: s.publicKey, expiresSlot: "5000" });
  assert.equal((await sdk.verifyTabToken(token, { programId: PID, domain: DOM, currentSlot: 5001 })).reason, "expired");
  const other = await sdk.newSessionKey();
  assert.equal((await sdk.verifyTabToken(token, { programId: PID, domain: DOM, sessionKeyHash: await sdk.sessionKeyHash(other.publicKey) })).reason, "session key is not this tab's");
  const raw = sdk.fromBase64Url(token);
  raw[67] ^= 1; // bump expires_slot
  assert.equal((await sdk.verifyTabToken(sdk.toBase64Url(raw), { programId: PID, domain: DOM })).reason, "bad signature");
  const swapped = sdk.fromBase64Url(token);
  swapped.set(sdk.decodeBase58(other.publicKey), 32); // another session key cannot adopt this signature
  assert.equal((await sdk.verifyTabToken(sdk.toBase64Url(swapped), { programId: PID, domain: DOM })).ok, false);
  assert.equal((await sdk.verifyTabToken(token, { programId: PID2, domain: DOM })).reason, "bad signature", "a token for one deployment is refused at another");
  assert.equal((await sdk.verifyTabToken(token, { programId: PID, domain: DOM2 })).reason, "bad signature", "A2-09: a token for one cluster is refused on another");
  await assert.rejects(sdk.makeTabToken({ tab, expiresSlot: 1, sessionSecretKey: s.seed }), /audience/);
  await assert.rejects(sdk.makeTabToken({ programId: PID, tab, expiresSlot: 1, sessionSecretKey: s.seed }), /audience/);
  assert.equal((await sdk.verifyTabToken("abc", { programId: PID, domain: DOM })).ok, false);
  // a 64-byte Solana secret key signs the same as its seed
  const full = sdk.concat(s.seed, sdk.decodeBase58(s.publicKey));
  assert.equal(await sdk.makeTabToken({ programId: PID, domain: DOM, domain: DOM, tab, expiresSlot: 5000n, sessionSecretKey: full }), token);
});

test("wrapEnv sets every client's base URL and keeps provider keys out", () => {
  const env = sdk.wrapEnv({ gateway: "http://127.0.0.1:5891/", tabToken: "TOK" });
  assert.equal(env.ANTHROPIC_BASE_URL, "http://127.0.0.1:5891/anthropic");
  assert.equal(env.ANTHROPIC_CUSTOM_HEADERS, "Apostille-Tab: TOK");
  assert.equal(env.OPENAI_BASE_URL, "http://127.0.0.1:5891/t/TOK/openai/v1");
  assert.equal(env.OPENROUTER_BASE_URL, "http://127.0.0.1:5891/t/TOK/openrouter/v1");
  for (const k of Object.keys(env)) assert.ok(!/API_KEY/.test(k));
  const p = sdk.wrapEnv({ gateway: "http://g", tabToken: "TOK", mode: "path", providers: ["anthropic"] });
  assert.deepEqual(p, { APOSTILLE_GATEWAY: "http://g", APOSTILLE_TAB: "TOK", ANTHROPIC_BASE_URL: "http://g/t/TOK/anthropic" });
  const anon = sdk.wrapEnv({ gateway: "http://g", publish: true });
  assert.equal(anon.OPENAI_BASE_URL, "http://g/openai/v1");
  assert.equal(anon.ANTHROPIC_CUSTOM_HEADERS, "Apostille-Publish: 1");
  assert.equal(sdk.shellExports({ A: "it's" }), "export A='it'\\''s'");
  assert.deepEqual(sdk.readApostilleHeaders({ "Apostille-Id": "x" }), { id: "x", receiptUrl: null, salt: null, promise: null });
  assert.equal(sdk.readApostilleHeaders(new Headers({ "apostille-id": "y" })).id, "y");
});
