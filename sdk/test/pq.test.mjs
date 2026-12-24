// Every receipt carries two signatures over one promise: Ed25519 and SLH-DSA-SHA2-128s. A receipt with either one wrong or missing
// is invalid, whatever else about it is right.
import { test } from "node:test";
import assert from "node:assert/strict";
import * as sdk from "../dist/index.js";
import { keypair, makeBatch, pq, pqSign, PROGRAM_ID, DOMAIN } from "./helpers.mjs";
import { pqGenerate, pqSigner } from "../../gateway/src/pq.mjs";

const kp = await keypair();
const { bundles, leaves } = await makeBatch(kp, 42, 2);
const good = bundles[0];
const PIN = pq.pub.toString("hex");
const failed = (v) => v.checks.filter((c) => !c.ok).map((c) => c.name);
const flip = (b64, at) => { const b = sdk.fromBase64(b64); b[at] ^= 1; return sdk.toBase64(b); };

test("both signatures right: valid", async () => {
  const v = await sdk.verifyBundle(good, { pqKey: PIN });
  assert.equal(v.ok, true, failed(v).join());
  assert.equal(sdk.fromBase64(good.pq_sig).length, sdk.PQ_SIG_BYTES);
});

test("post-quantum signature missing, empty, cut or changed: invalid", async () => {
  for (const pq_sig of [undefined, null, "", good.pq_sig.slice(0, 400), "not base64 at all", flip(good.pq_sig, 0), flip(good.pq_sig, 4000), flip(good.pq_sig, 7855)]) {
    const v = await sdk.verifyBundle({ ...good, pq_sig }, { pqKey: PIN });
    assert.equal(v.ok, false); assert.equal(v.level, "invalid");
    assert.deepEqual(failed(v), ["post-quantum signature"], "the Ed25519 half is right, so only this check fails");
  }
});

test("Ed25519 signature missing or changed while the post-quantum one is right: invalid", async () => {
  for (const promise_sig of [undefined, "", "00".repeat(64), bundles[1].promise_sig]) {
    const v = await sdk.verifyBundle({ ...good, promise_sig }, { pqKey: PIN });
    assert.equal(v.ok, false);
    assert.deepEqual(failed(v), ["promise signature"]);
  }
});

test("a post-quantum signature of another receipt, place, slot, program or cluster: invalid", async () => {
  const others = [
    bundles[1].pq_sig,
    await pqSign(PROGRAM_ID, DOMAIN, kp.address, 42, 1, leaves[0], 1005),
    await pqSign(PROGRAM_ID, DOMAIN, kp.address, 43, 0, leaves[0], 1005),
    await pqSign(PROGRAM_ID, DOMAIN, kp.address, 42, 0, leaves[0], 1006),
    await pqSign(sdk.encodeBase58(new Uint8Array(32).fill(1)), DOMAIN, kp.address, 42, 0, leaves[0], 1005),
    await pqSign(PROGRAM_ID, sdk.MAINNET_DOMAIN, kp.address, 42, 0, leaves[0], 1005),
  ];
  for (const pq_sig of others) assert.deepEqual(failed(await sdk.verifyBundle({ ...good, pq_sig }, { pqKey: PIN })), ["post-quantum signature"]);
});

test("someone who can forge Ed25519 but holds another post-quantum key: invalid, even if the bundle brings that key along", async () => {
  const thief = await pqSigner(await pqGenerate());
  const pq_sig = await pqSign(PROGRAM_ID, DOMAIN, kp.address, 42, 0, leaves[0], 1005, thief);
  const v = await sdk.verifyBundle({ ...good, pq_sig, pq_key: thief.pub.toString("hex") }, { pqKey: PIN });
  assert.deepEqual(failed(v), ["post-quantum signature"]);
  assert.equal((await sdk.verifyBundle({ ...good, pq_sig }, { pqKey: thief.pub })).ok, true, "the signature itself is a real one, under the key nobody pinned");
});

test("no pinned key, another algorithm name, no implementation: refused, never skipped", async () => {
  const pin = process.env.APOSTILLE_PQ_PUB;
  delete process.env.APOSTILLE_PQ_PUB;
  try { assert.deepEqual(failed(await sdk.verifyBundle(good)), ["post-quantum signature"]); } finally { process.env.APOSTILLE_PQ_PUB = pin; }
  assert.equal((await sdk.verifyBundle({ ...good, pq_alg: "none" }, { pqKey: PIN })).ok, false);
  assert.equal((await sdk.verifyBundle(good, { pqKey: PIN, pqVerify: () => { throw new Error("no SLH-DSA here"); } })).ok, false);
  assert.equal((await sdk.verifyBundle(good, { pqKey: PIN, pqVerify: () => null })).ok, false, "only a plain true counts");
  assert.equal((await sdk.verifyBundle(good, { pqKey: "zz" })).ok, false);
});

test("the Ed25519 signature or the bare promise cannot stand in for the tagged message", async () => {
  const bare = await pqSigner(await pqGenerate());
  assert.equal(sdk.TAG_PQ, "APOSTILLE-PQ-1");
  const promise = sdk.promiseMessage(PROGRAM_ID, DOMAIN, kp.address, 42, 0, leaves[0], 1005);
  const m = sdk.pqMessage({ programId: PROGRAM_ID, domain: DOMAIN, notary: kp.address, batchSeq: 42, leafIndex: 0, leaf: leaves[0], issueSlot: 1005 });
  assert.equal(m.length, promise.length + 14);
  const s = new Uint8Array(await bare.sign(Buffer.from(promise)));
  assert.equal(await sdk.nodePqVerify(new Uint8Array(bare.pub), m, s), true);
  assert.equal(await sdk.nodePqVerify(new Uint8Array(bare.pub), promise, s), false);
});
