// The program owns the bytes: program/test/vectors.json. Every encoder in the SDK reproduces every vector byte for byte.
import { test } from "node:test";
import assert from "node:assert/strict";
import * as sdk from "../dist/index.js";

import { execFileSync } from "node:child_process";
// the committed vectors (HEAD), not the program agent's working tree
let V = null;
try {
  V = JSON.parse(execFileSync("git", ["show", "HEAD:program/test/vectors.json"], { cwd: new URL("..", import.meta.url).pathname }).toString());
} catch {}
const skip = V ? false : "program/test/vectors.json not committed yet";
const b58 = (hex) => sdk.encodeBase58(sdk.fromHex(hex));
const toFields = (f) => ({ ...f, notary: b58(f.notary), tab: b58(f.tab), batch_seq: String(f.batch_seq), after_slot: String(f.after_slot), t_start_ms: String(f.t_start_ms), t_end_ms: String(f.t_end_ms) });

test("receipt layout, fixed length, flags and tags match the program", { skip }, () => {
  assert.equal(V.receipt_fixed_length, 277);
  assert.deepEqual(V.receipt_layout.map((x) => x[0]), sdk.RECEIPT_LAYOUT.map((x) => x[0]));
  assert.equal(V.flags.exempt, 64);
  assert.equal(V.flags.x402, 128);
  assert.equal(V.flags.reserved_mask, 0xff00);
  assert.equal(V.tags.leaf.ascii, sdk.TAG_LEAF);
  assert.equal(V.tags.promise.ascii, sdk.TAG_PROMISE);
  assert.equal(V.tags.head.ascii, sdk.TAG_HEAD);
  assert.equal(V.tags.settle.ascii, sdk.TAG_SETTLE);
  assert.equal(V.domain.genesis_b58, sdk.MAINNET_DOMAIN);
  // the program's vectors still name the on-chain tab tag; the gateway's token uses APOSTILLE-TAB-2 (A2-09)
  assert.match(V.tags.tab.ascii, /^APOSTILLE-TAB-[12]$/);
  assert.equal(V.tags.batch.ascii, sdk.TAG_BATCH);
  assert.equal(V.tags.cosign.ascii, sdk.TAG_COSIGN);
});

test("every receipt encodes to the program's bytes and leaf; decode round-trips", { skip }, async () => {
  for (const r of V.batch.receipts) {
    const fields = toFields(r.fields);
    const bytes = sdk.encodeReceipt(fields);
    assert.equal(sdk.toHex(bytes), r.bytes, r.label);
    assert.equal(sdk.toHex(await sdk.leafOf(bytes)), r.leaf, r.label);
    assert.deepEqual(sdk.decodeReceipt(sdk.fromHex(r.bytes)), { ...fields, request_commit: fields.request_commit, model_reported: fields.model_reported });
  }
});

test("batch root, every proof, promises and the head", { skip }, async () => {
  const leaves = V.batch.receipts.map((r) => sdk.fromHex(r.leaf));
  assert.equal(sdk.toHex(await sdk.merkleRoot(leaves)), V.batch.root);
  for (const p of V.batch.proofs) {
    assert.deepEqual((await sdk.inclusionPath(p.leaf_index, leaves)).map(sdk.toHex), p.proof);
    assert.ok(await sdk.verifyInclusion({ leafHash: leaves[p.leaf_index], index: p.leaf_index, treeSize: leaves.length, path: p.proof, rootHash: V.batch.root }));
  }
  const notary = V.keys.notary.public_b58;
  for (const p of V.batch.promises) {
    const r = V.batch.receipts[p.leaf_index];
    const msg = sdk.promiseMessage(V.program_id, V.domain.genesis_b58, notary, V.batch.seq, p.leaf_index, r.leaf, p.issue_slot ?? r.fields.after_slot);
    assert.equal(sdk.toHex(msg), p.msg, `promise ${p.leaf_index}`);
    assert.ok(await sdk.ed25519Verify(sdk.fromHex(V.keys.notary.public_hex), msg, sdk.fromHex(p.sig)));
  }
  const h = V.batch.head;
  const hm = sdk.headMessage(V.program_id, V.domain.hex, notary, V.batch.seq, h.size, h.root, h.first_after_slot, h.last_after_slot);
  assert.equal(sdk.toHex(hm), h.msg, "head");
  assert.ok(await sdk.ed25519Verify(sdk.fromHex(V.keys.notary.public_hex), hm, sdk.fromHex(h.sig)));
});

test("trees of every size, epoch batch leaves and paths, cosign samples, report_data, model hash, tab session hash", { skip }, async () => {
  for (const t of V.trees) {
    const leaves = t.leaves.map(sdk.fromHex);
    assert.equal(sdk.toHex(await sdk.merkleRoot(leaves)), t.root, `size ${t.size}`);
    for (let i = 0; i < t.size; i++) assert.deepEqual((await sdk.inclusionPath(i, leaves)).map(sdk.toHex), t.proofs[i], `size ${t.size} index ${i}`);
  }
  const e = V.epoch;
  const bl = [];
  for (const b of e.batches) {
    if (b.signers) assert.equal(sdk.toHex(await sdk.signersHash(b.signers.map(sdk.fromHex))), b.signers_hash, `signers chain ${b.seq}`);
    const leaf = await sdk.batchLeaf(b.seq, b.size, b.root, b.posted_slot, b.cosigns, b.signers_hash);
    assert.equal(sdk.toHex(leaf), b.batch_leaf, `batch ${b.seq}`);
    bl.push(leaf);
  }
  const eroot = sdk.toHex(await sdk.merkleRoot(bl));
  if (e.root) assert.equal(eroot, e.root);
  for (const [i, b] of e.batches.entries()) if (b.path) assert.ok(await sdk.verifyInclusion({ leafHash: bl[i], index: i, treeSize: bl.length, path: b.path, rootHash: eroot }), `epoch path ${b.seq}`);
  if (V.settle) {
    const st = V.settle;
    const m = sdk.settleMessage(V.program_id, V.domain.genesis_b58, st.tab_b58 ?? sdk.encodeBase58(sdk.fromHex(st.tab)), st.generation, st.paid_calls, st.exempt_calls, st.tokens_in, st.tokens_out, st.meter_root);
    assert.equal(sdk.toHex(m), st.msg, "settle message");
  }
  for (const c of V.cosign_samples) assert.equal(await sdk.sampleIndex(c.seed, c.root, sdk.fromHex(c.witness), c.size), c.index);
  assert.equal(sdk.toHex(await sdk.notaryReportData(V.notary_report_data.program_id, sdk.fromHex(V.notary_report_data.notary))), V.notary_report_data.report_data);
  assert.equal(sdk.toHex(await sdk.modelHash(V.model_hash.model)), V.model_hash.sha256);
  assert.equal(await sdk.sessionKeyHash(V.keys.tab_session.public_b58), V.tab.session_key_hash);
});
