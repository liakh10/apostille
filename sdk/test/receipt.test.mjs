import { test } from "node:test";
import assert from "node:assert/strict";
import * as sdk from "../dist/index.js";
import { keypair, makeBatch, sampleReceipt, PROGRAM_ID, DOMAIN } from "./helpers.mjs";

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
  assert.throws(() => sdk.decodeReceipt(sdk.encodeReceipt({ ...r, flags: 0x100 })), /reserved/);
  assert.throws(() => sdk.decodeReceipt(sdk.encodeReceipt({ ...r, flags: 0b11000 })), /grade 3/);
  assert.equal(b.length - r.model_requested.length - r.model_reported.length, 277, "program RECEIPT_FIXED");
});

test("flags encode and decode", () => {
  for (const g of ["B", "A", "A+"]) {
    const f = { streamed: true, salted: true, published: false, grade: g, upstream_error: true, exempt: g === "A", x402: g !== "A" };
    assert.deepEqual(sdk.decodeFlags(sdk.encodeFlags(f)), f);
  }
  assert.equal(sdk.decodeFlags(0b11000).grade, "unknown");
  assert.equal(sdk.parseStrictJson("1.5e3"), 1500);
});

test("a whole batch verifies offline; every tamper is caught", async () => {
  const kp = await keypair(9);
  for (const n of [1, 2, 3, 5, 8, 13]) {
    const { bundles, root } = await makeBatch(kp, 42, n);
    for (const b of bundles) {
      const v = await sdk.verifyBundle(b);
      assert.equal(v.ok, true, JSON.stringify(v.checks));
      assert.equal(v.level, "included");
      assert.equal(v.grade, "unverified");
      assert.equal(v.claimed_grade, "B");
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
  assert.equal((await bad((c) => (c.issue_slot = "1006"))).ok, false, "issue slot is signed");
  assert.equal((await bad((c) => (c.receipt.after_slot = "2000"))).ok, false, "issued before the call started");
  assert.equal((await bad((c) => delete c.program_id)).ok, false, "a program id is required");
  assert.equal((await bad((c) => delete c.domain)).ok, false, "a cluster domain is required");
  assert.equal((await sdk.verifyBundle(b, { domain: sdk.MAINNET_DOMAIN })).ok, false, "A2-09: a test-cluster receipt never counts on mainnet");
  assert.equal((await sdk.verifyBundle(b, { programId: sdk.encodeBase58(new Uint8Array(32).fill(1)) })).ok, false, "another deployment");
  assert.equal((await bad((c) => (c.leaf = "00".repeat(32)))).ok, false, "bad leaf claim");
  assert.equal((await bad((c) => (c.format = "other"))).ok, false, "format");
  assert.equal((await bad((c) => (c.receipt.version = 2))).ok, false, "version");
  // another notary's key cannot sign for this one
  const other = await keypair(10);
  const forged = await bad(async () => {});
  assert.equal(forged.ok, true);
  const leaf = sdk.fromHex(b.leaf);
  const sig = await sdk.ed25519Sign(other.seed, sdk.promiseMessage(PROGRAM_ID, DOMAIN, kp.address, 42, 2, leaf, 1005));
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
  const reqC = await sdk.requestCommit(salt, request);
  const resC = await sdk.responseCommit(salt, response);
  assert.notEqual(await sdk.requestCommit(salt, request), await sdk.responseCommit(salt, request), "request and response commits are domain separated");
  // key order and whitespace never change the commit
  assert.equal(await sdk.requestCommit(salt, JSON.stringify({ messages: request.messages, max_tokens: 16, model: request.model }, null, 2)), reqC);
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

test("AP-19/AP-04: unauthenticated roots stay 'promised'; the registered grade wins over the claimed one", async () => {
  const kp = await keypair(13);
  const { bundles, root } = await makeBatch(kp, 7, 3, PROGRAM_ID, () => ({ flags: sdk.encodeFlags({ grade: "A" }) }));
  const noHead = structuredClone(bundles[0]);
  delete noHead.batch.head_sig;
  const v = await sdk.verifyBundle(noHead);
  assert.equal(v.ok, true);
  assert.equal(v.level, "promised");
  assert.equal((await sdk.verifyBundle(noHead, { expectRoot: root })).level, "included", "a pinned root authenticates");
  assert.equal((await sdk.verifyBundle(noHead, { expectRoot: "00".repeat(32) })).ok, false);
  const g = await sdk.verifyBundle(bundles[0], { registeredGrade: "B" });
  assert.equal(g.ok, false, "claims A, registered B");
  assert.equal(g.grade, "B");
  assert.equal((await sdk.verifyBundle(bundles[0], { registeredGrade: "A" })).grade, "A");
  assert.equal((await sdk.verifyBundle(bundles[0])).grade, "unverified");
  assert.equal((await sdk.verifyBundle(bundles[0])).claimed_grade, "A");
});

test("strict JSON: duplicate keys, unsafe integers, lone surrogates and junk are refused; salts are 32 bytes", async () => {
  const salt = new Uint8Array(32).fill(1);
  for (const bad of ['{"a":1,"a":2}', '{"seed":12345678901234567890}', '{"x":-9007199254740992}', '"\\ud800"', '{"a":1} x', "[1,]", "{'a':1}", "01", '{"a":1e400}', '{"seed":12345678901234567890e0}', '{"x":1e21}'])
    await assert.rejects(sdk.requestCommit(salt, bad), /strict JSON/, bad);
  assert.deepEqual(sdk.parseStrictJson(' {"a":[1,2.5,-3e2,true,false,null,"\\u00e9\\ud83d\\ude00"],"__proto__":{"x":1}} '), JSON.parse('{"a":[1,2.5,-300,true,false,null,"é😀"],"__proto__":{"x":1}}'));
  assert.equal(Object.getPrototypeOf(sdk.parseStrictJson('{"__proto__":{"x":1}}')), Object.prototype);
  assert.equal(sdk.parseStrictJson("9007199254740991"), 9007199254740991);
  await assert.rejects(sdk.requestCommit(new Uint8Array(31), "{}"), /32 bytes/);
  await assert.rejects(sdk.commit(new Uint8Array(33), "{}"), /32 bytes/);
});

test("epoch proof with the program's batch leaf (posted slot + frozen cosigns)", async () => {
  const kp = await keypair(14);
  const leaves = [];
  let target;
  for (let s = 0; s < 3; s++) {
    const { bundles, root } = await makeBatch(kp, s, 2);
    leaves.push(await sdk.batchLeaf(s, 2, root, 2000 + s, 3, "ab".repeat(32)));
    if (s === 2) target = bundles[0];
  }
  const eroot = await sdk.merkleRoot(leaves);
  const path = (await sdk.inclusionPath(2, leaves)).map(sdk.toHex);
  target.epoch = { n: "0", root: sdk.toHex(eroot), index: 2, size: 3, path, posted_slot: "2002", cosigns: 3, signers_hash: "ab".repeat(32) };
  assert.equal((await sdk.verifyBundle(target)).level, "epoch");
  target.epoch.cosigns = 4;
  assert.equal((await sdk.verifyBundle(target)).ok, false, "cosign count is bound");
});

test("the gateway's /r/:id view verifies as it is", async () => {
  const kp = await keypair(15);
  const { bundles } = await makeBatch(kp, 4, 3);
  const b = bundles[1];
  const bytes = sdk.encodeReceipt(b.receipt);
  const view = {
    id: "abc", notary: kp.address, grade: "B", seq: "4", index: 1, leaf: b.leaf, promise_sig: b.promise_sig, pq_alg: b.pq_alg, pq_sig: b.pq_sig, receipt_hex: sdk.toHex(bytes),
    receipt: { junk: true }, status: "closed",
    head: { v: 1, notary: kp.address, seq: "4", size: 3, root: b.batch.root, first_after_slot: "1000", last_after_slot: "1000", head_sig: b.batch.head_sig },
    proof: b.proof,
    issue_slot: "1005",
    program_id: PROGRAM_ID,
    domain: DOMAIN,
  };
  const v = await sdk.verifyBundle(view, { programId: PROGRAM_ID });
  assert.equal(v.ok, true, JSON.stringify(v.checks));
  assert.equal(v.level, "included");
  const open = { ...view, head: null, proof: null, status: "promised" };
  assert.equal((await sdk.verifyBundle(open)).level, "promised", "program_id from the view");
  const bad = { ...view, receipt_hex: view.receipt_hex.slice(0, -2) + "01" };
  assert.equal((await sdk.verifyBundle(bad, { programId: PROGRAM_ID })).ok, false);
  assert.equal((await sdk.verifyBundle({ nothing: 1 })).ok, false);
});

test("FZ-01: a leading U+FEFF in a model string survives decode, so bytes round-trip", async () => {
  const kp = await keypair(16);
  for (const m of ["\ufeffclaude-haiku-5-5", "\ufeff", "a\ufeffb", "\ufeff\ufeffx"]) {
    const r = sampleReceipt(kp.address, 1, 0, { model_requested: m, model_reported: m });
    const b = sdk.encodeReceipt(r);
    const d = sdk.decodeReceipt(b);
    assert.equal(d.model_requested, m);
    assert.equal(d.model_reported, m);
    assert.deepEqual(sdk.encodeReceipt(d), b);
    assert.equal(sdk.toHex(await sdk.leafOf(d)), sdk.toHex(await sdk.leafOf(b)));
  }
  // the IDL borsh reader keeps it too
  const s = new sdk.borsh.Reader(sdk.concat(Uint8Array.of(5, 0, 0, 0), new TextEncoder().encode("\ufeffab")));
  assert.equal(s.read({}, "string"), "\ufeffab");
});
