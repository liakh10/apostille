/* the program's canonical vectors (program/test/vectors.json), byte for byte */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { fromHex, hex, fromB58, edVerify32 } from '../lib/bytes.mjs';
import { encodeReceipt, decodeReceipt, leafOf, promiseMsg, headMsg, batchLeaf, signersHash, sampleIndex, reportData } from '../lib/receipt.mjs';
import { root, inclusionPath, verifyInclusion } from '../lib/merkle.mjs';

const f = new URL('../../program/test/vectors.json', import.meta.url);
const v = fs.existsSync(f) ? JSON.parse(fs.readFileSync(f, 'utf8')) : null;
const B = { pk: ['notary', 'tab'], b32: ['request_commit', 'response_commit', 'provider_request_id_hash', 'tls_spki_hash', 'after_blockhash'] };
const fields = x => Object.fromEntries(Object.entries(x).map(([k, val]) => [k, [...B.pk, ...B.b32].includes(k) ? fromHex(val, 32) : ['batch_seq', 'after_slot', 't_start_ms', 't_end_ms'].includes(k) ? BigInt(val) : val]));

test('vectors: receipts, leaves, batch root and proofs, promises, heads', { skip: !v && 'no vectors' }, () => {
  const P = fromB58(v.program_id, 32), b = v.batch, N = fromHex(b.notary, 32);
  const leaves = b.receipts.map(r => {
    const bytes = encodeReceipt(fields(r.fields));
    assert.equal(hex(bytes), r.bytes, r.label);
    assert.equal(hex(encodeReceipt(decodeReceipt(bytes))), r.bytes);
    assert.equal(hex(leafOf(bytes)), r.leaf);
    return leafOf(bytes);
  });
  assert.equal(hex(root(leaves)), b.root);
  for (const p of b.proofs) {
    assert.deepEqual(inclusionPath(leaves, p.leaf_index).map(hex), p.proof);
    assert.ok(verifyInclusion(leaves[p.leaf_index], p.leaf_index, b.size, p.proof.map(x => fromHex(x)), fromHex(b.root)));
  }
  for (const p of b.promises) {
    const m = promiseMsg(P, N, BigInt(b.seq), p.leaf_index, leaves[p.leaf_index], BigInt(p.issue_slot));
    assert.equal(hex(m), p.msg); assert.equal(m.length, 135);
    assert.ok(edVerify32(N, m, fromHex(p.sig)));
  }
  for (const h of [b.head, b.conflicting_head]) {
    const m = fromHex(h.msg);
    assert.equal(m.length, 140);
    const dv = new DataView(m.buffer);
    const head = { seq: BigInt(b.seq), size: dv.getUint32(88, true), root: m.slice(92, 124), first_after_slot: dv.getBigUint64(124, true), last_after_slot: dv.getBigUint64(132, true) };
    assert.equal(hex(headMsg(P, N, head)), h.msg);
    assert.ok(edVerify32(N, m, fromHex(h.sig)));
  }
});

test('vectors: trees of every listed size, epoch batch leaves v2 with signers_hash, cosign samples, report_data', { skip: !v && 'no vectors' }, () => {
  for (const t of v.trees) {
    const l = t.leaves.map(x => fromHex(x));
    assert.equal(hex(root(l)), t.root);
    t.proofs.forEach((p, i) => assert.deepEqual(inclusionPath(l, i).map(hex), p));
  }
  const e = v.epoch;
  const bl = e.batches.map(x => {
    const sh = signersHash(x.signers.map(s => fromHex(s, 32)));
    assert.equal(hex(sh), x.signers_hash);
    const leaf = batchLeaf(BigInt(x.seq), x.size, fromHex(x.root), BigInt(x.posted_slot), x.cosigns, sh);
    assert.equal(hex(leaf), x.batch_leaf);
    return leaf;
  });
  assert.equal(hex(root(bl)), e.root);
  e.batches.forEach((x, j) => assert.deepEqual(inclusionPath(bl, j).map(hex), x.path));
  for (const s of v.cosign_samples) assert.equal(sampleIndex(fromHex(s.seed), fromHex(s.root), fromHex(s.witness), s.size), s.index);
  const rd = v.notary_report_data;
  assert.equal(hex(reportData(fromB58(rd.program_id), fromHex(rd.notary)).slice(0, 32)), rd.report_data);
});
