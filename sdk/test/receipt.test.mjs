import { test } from "node:test";
import assert from "node:assert/strict";
import * as sdk from "../dist/index.js";
import { keypair, makeBatch, sampleReceipt, PROGRAM_ID } from "./helpers.mjs";

test("receipt round-trips through borsh and rejects bad input", async () => {
  const kp = await keypair(7);
  const r = sampleReceipt(kp.address, 3, 5);
  const b = sdk.encodeReceipt(r);
  assert.deepEqual(sdk.decodeReceipt(b), r);
  // fixed part + two strings
  const fixed = 1 + 32 + 8 + 4 + 2 + 2 + 32 * 2 + 4 + 4 + 32 * 3 + 8 * 3 + 32 + 2 + 2;
  assert.equal(b.length, fixed + r.model_requested.length + r.model_reported.length);
  assert.throws(() => sdk.decodeReceipt(sdk.concat(b, Uint8Array.of(0))), /trailing/);
  assert.throws(() => sdk.decodeReceipt(b.subarray(0, b.length - 1)), /too short/);
  assert.throws(() => sdk.encodeReceipt({ ...r, model_reported: "x".repeat(65) }), /64 bytes/);
  assert.throws(() => sdk.encodeReceipt({ ...r, usage_in: -1 }), /u32/);
  assert.throws(() => sdk.encodeReceipt({ ...r, batch_seq: (1n << 64n).toString() }), /u64/);
  assert.throws(() => sdk.encodeReceipt({ ...r, request_commit: "ab" }), /32 bytes/);
  const { model_reported, ...missing } = r;
  assert.throws(() => sdk.encodeReceipt(missing), /missing/);
});

test("flags encode and decode", () => {
  for (const g of ["B", "A", "A+"]) {
    const f = { streamed: true, salted: true, published: false, grade: g, upstream_error: true, exempt: g === "A", x402: g !== "A" };
    assert.deepEqual(sdk.decodeFlags(sdk.encodeFlags(f)), f);
  }
  assert.equal(sdk.decodeFlags(0b11000).grade, "unknown");
});

test("a whole batch verifies offline; every tamper is caught", async () => {
  const kp = await keypair(9);
  for (const n of [1, 2, 3, 5, 8, 13]) {
    const { bundles, root } = await makeBatch(kp, 42, n);
    for (const b of bundles) {
      const v = await sdk.verifyBundle(b);
      assert.equal(v.ok, true, JSON.stringify(v.checks));
      assert.equal(v.level, "included");
      assert.equal(v.grade, "B");
      assert.equal(v.summary.provider, "anthropic");
      assert.equal((await sdk.verifyBundle(b, { expectRoot: root })).ok, true);
    }
  }
  const { bundles } = await makeBatch(kp, 42, 4);
  const b = bundles[2];
  const bad = async (mut) => {
    const c = structuredClone(b);
    mut(c);
    return sdk.verifyBundle(c);
  };
  assert.equal((await bad((c) => (c.receipt.usage_out += 1))).ok, false, "changed usage");
  assert.equal((await bad((c) => (c.receipt.model_reported = "gpt-6"))).ok, false, "changed model");
  assert.equal((await bad((c) => (c.receipt.leaf_index = 1))).ok, false, "moved index");
  assert.equal((await bad((c) => (c.promise_sig = "00".repeat(64)))).ok, false, "bad promise");
  assert.equal((await bad((c) => (c.proof.path[0] = "00".repeat(32)))).ok, false, "bad path");
  assert.equal((await bad((c) => (c.batch.root = "00".repeat(32)))).ok, false, "bad root");
  assert.equal((await bad((c) => (c.batch.head_sig = "00".repeat(64)))).ok, false, "bad head");
  assert.equal((await bad((c) => (c.batch.last_after_slot = "1001"))).ok, false, "head window changed");
  assert.equal((await bad((c) => (c.receipt.after_slot = "999"))).ok, false, "receipt outside the window");
  assert.equal((await bad((c) => (c.leaf = "00".repeat(32)))).ok, false, "bad leaf claim");
  assert.equal((await bad((c) => (c.format = "other"))).ok, false, "format");
  assert.equal((await bad((c) => (c.receipt.version = 2))).ok, false, "version");
  // another notary's key cannot sign for this one
  const other = await keypair(10);
  const forged = await bad(async () => {});
  assert.equal(forged.ok, true);
  const leaf = sdk.fromHex(b.leaf);
  const sig = await sdk.ed25519Sign(other.seed, sdk.promiseMessage(42, 2, leaf));
  assert.equal((await bad((c) => (c.promise_sig = sdk.toHex(sig)))).ok, false, "foreign promise");
  // a promise alone (no batch yet) is level "promised"
  const p = structuredClone(b);
  delete p.batch;
  delete p.proof;
  const vp = await sdk.verifyBundle(p);
  assert.equal(vp.ok, true);
  assert.equal(vp.level, "promised");
  // base58 signatures are accepted too
  const b58 = structuredClone(b);
  b58.promise_sig = sdk.encodeBase58(sdk.fromHex(b.promise_sig));
  assert.equal((await sdk.verifyBundle(b58)).ok, true);
});

test("epoch proof: the batch's epoch leaf inside the epoch root", async () => {
  const kp = await keypair(11);
  const eleaves = [];
  let target;
  for (let s = 576; s < 581; s++) {
    const { bundles, root } = await makeBatch(kp, s, 3);
    eleaves.push(await sdk.epochLeaf(s, 3, root));
    if (s === 579) target = bundles[1];
  }
  const eroot = await sdk.merkleRoot(eleaves);
  const path = await sdk.inclusionPath(3, eleaves);
  target.epoch = { n: "1", root: sdk.toHex(eroot), index: 3, size: 5, path: path.map(sdk.toHex) };
  const v = await sdk.verifyBundle(target);
  assert.equal(v.ok, true, JSON.stringify(v.checks));
  assert.equal(v.level, "epoch");
  assert.equal((await sdk.verifyBundle({ ...target, epoch: { ...target.epoch, n: "0" } })).ok, false, "wrong epoch number");
  assert.equal((await sdk.verifyBundle({ ...target, epoch: { ...target.epoch, index: 2 } })).ok, false, "wrong position");
});

test("salted commits: reveal proves the exact request and response", async () => {
  const kp = await keypair(12);
  const salt = sdk.newSalt();
  const request = { model: "claude-haiku-5-5", max_tokens: 16, messages: [{ role: "user", content: "Is 7 prime? ✓" }] };
  const response = { id: "msg_1", content: [{ type: "text", text: "Yes." }], usage: { output_tokens: 2, input_tokens: 9 } };
  const reqC = await sdk.commit(salt, request);
  const resC = await sdk.commit(salt, response);
  // key order and whitespace never change the commit
  assert.equal(await sdk.commit(salt, JSON.stringify({ messages: request.messages, max_tokens: 16, model: request.model }, null, 2)), reqC);
  const { bundles } = await makeBatch(kp, 1, 2, PROGRAM_ID, (i) => (i === 0 ? { request_commit: reqC, response_commit: resC } : {}));
  const ok = await sdk.verifyBundle(bundles[0], { reveal: { salt, request, response } });
  assert.equal(ok.ok, true, JSON.stringify(ok.checks));
  assert.equal(ok.checks.filter((c) => c.name.includes("commit")).length, 2);
  const wrong = await sdk.verifyBundle(bundles[0], { reveal: { salt, request, response: { ...response, content: [{ type: "text", text: "No." }] } } });
  assert.equal(wrong.ok, false);
  const wrongSalt = await sdk.verifyBundle(bundles[0], { reveal: { salt: sdk.newSalt(), request } });
  assert.equal(wrongSalt.ok, false);
  // bytes form
  const ok2 = await sdk.verifyBundle(bundles[0], { reveal: { salt, request_b64: sdk.toBase64(sdk.jcsBytes(request)) } });
  assert.equal(ok2.ok, true);
});

test("JCS follows RFC 8785 examples", () => {
  assert.equal(sdk.jcs({ b: 1, a: [true, null, "x"], c: { z: 1e21, y: 0.000001, x: -0 } }), '{"a":[true,null,"x"],"b":1,"c":{"x":0,"y":0.000001,"z":1e+21}}');
  assert.equal(sdk.jcs({ "€": 1, "\r": 2, "1": 3, "😀": 4, "ö": 5 }), '{"\\r":2,"1":3,"ö":5,"€":1,"😀":4}');
  assert.equal(sdk.jcs(" \u0007"), '" \\u0007"');
  assert.throws(() => sdk.jcs(NaN));
});
