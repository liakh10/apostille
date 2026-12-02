import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { randomBytes, generateKeyPairSync } from 'node:crypto';
import { sha256, signer, b58, fromB58, hex, equal, concat, u16le } from '../lib/bytes.mjs';
import { root, inclusionPath, allPaths, verifyInclusion, rootFromPath, consistencyProof, verifyConsistency, nodeHash } from '../lib/merkle.mjs';
import { encodeReceipt, decodeReceipt, leafOf, sampleIndex, batchLeaf, receiptView, receiptFromView, measurementDigest, reportData } from '../lib/receipt.mjs';
import { DirStore, batchPath, isStorePath } from '../lib/store.mjs';
import { readBatch, checkBatch } from '../lib/batch.mjs';
import { SimNotary, fakeReceipt } from '../lib/sim.mjs';
import { newKey } from './helpers.mjs';

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'apostille-log-'));
const PROGRAM = randomBytes(32), DOMAIN = randomBytes(32);

function recursiveRoot(h) {
  if (h.length === 0) return sha256();
  if (h.length === 1) return h[0];
  let k = 1; while (k * 2 < h.length) k *= 2;
  return nodeHash(recursiveRoot(h.slice(0, k)), recursiveRoot(h.slice(k)));
}

test('merkle: iterative root equals the RFC 9162 recursive definition, every path verifies, tampering fails', () => {
  for (let n = 1; n <= 70; n++) {
    const leaves = Array.from({ length: n }, () => randomBytes(32));
    const r = root(leaves);
    assert.ok(equal(r, recursiveRoot(leaves)), `n=${n}`);
    const all = allPaths(leaves);
    assert.ok(equal(all.root, r));
    for (let i = 0; i < n; i++) {
      const p = inclusionPath(leaves, i);
      assert.deepEqual(p.map(hex), all.paths[i].map(hex));
      assert.ok(verifyInclusion(leaves[i], i, n, p, r));
      assert.ok(equal(rootFromPath(leaves[i], i, n, p), r));
      if (n > 1) {
        assert.ok(!verifyInclusion(leaves[i], (i + 1) % n, n, p, r) || equal(leaves[i], leaves[(i + 1) % n]));
        const bad = p.map(x => Uint8Array.from(x)); bad[0][0] ^= 1;
        assert.ok(!verifyInclusion(leaves[i], i, n, bad, r));
      }
    }
  }
});

test('merkle: consistency proofs between every pair of sizes', () => {
  const leaves = Array.from({ length: 40 }, () => randomBytes(32));
  for (let m = 0; m <= 40; m++) for (let n = m; n <= 40; n++) {
    const p = consistencyProof(leaves.slice(0, n), m);
    assert.ok(verifyConsistency(m, n, root(leaves, 0, m), root(leaves, 0, n), p), `${m}->${n}`);
    if (m > 0 && m < n) assert.ok(!verifyConsistency(m, n, randomBytes(32), root(leaves, 0, n), p));
  }
});

test('receipt: borsh round trip, strict decode, view round trip, leaf tag', () => {
  const k = newKey();
  const r = fakeReceipt({ notary: k.publicKey, seq: 7, index: 3, afterSlot: 1234 });
  const b = encodeReceipt(r);
  const d = decodeReceipt(b);
  assert.ok(equal(encodeReceipt(d), b));
  assert.throws(() => decodeReceipt(concat(b, Uint8Array.of(0))), /trailing/);
  assert.throws(() => decodeReceipt(b.slice(0, b.length - 1)), /truncated/);
  const bad = b.slice(); bad[0] = 2; assert.throws(() => decodeReceipt(bad), /version/);
  assert.ok(equal(encodeReceipt(receiptFromView(JSON.parse(JSON.stringify(receiptView(d))))), b));
  assert.ok(equal(leafOf(b), sha256(Uint8Array.of(0), 'APOSTILLE-1', b)));
  assert.throws(() => encodeReceipt({ ...r, model_reported: 'x'.repeat(65) }), /64/);
  // FZ-01: a leading U+FEFF survives decode, so the re-encoded bytes (and the leaf) are the same
  const bom = encodeReceipt({ ...r, model_requested: '\uFEFFclaude', model_reported: '\uFEFF' });
  const bd = decodeReceipt(bom);
  assert.equal(bd.model_requested, '\uFEFFclaude'); assert.equal(bd.model_reported, '\uFEFF');
  assert.ok(equal(encodeReceipt(bd), bom));
  assert.ok(equal(encodeReceipt(receiptFromView(JSON.parse(JSON.stringify(receiptView(bd))))), bom));
  assert.throws(() => encodeReceipt({ ...r, usage_in: 2 ** 32 }), /range/);
  assert.throws(() => encodeReceipt({ ...r, usage_in: -1 }), /range/);
  assert.throws(() => decodeReceipt(encodeReceipt({ ...r, flags: 0x100 })), /reserved/);
  assert.throws(() => decodeReceipt(encodeReceipt({ ...r, flags: 3 << 3 })), /grade/);
});

test('derived values: sample index in range and witness-specific, epoch leaf, measurement, report_data', () => {
  const rt = randomBytes(32);
  const seen = new Set();
  for (let i = 0; i < 50; i++) { const s = sampleIndex(randomBytes(32), rt, randomBytes(32), 4096); assert.ok(s >= 0 && s < 4096); seen.add(s); }
  assert.ok(seen.size > 40);
  assert.equal(sampleIndex(randomBytes(32), rt, randomBytes(32), 1), 0);
  assert.equal(batchLeaf(5n, 9, rt, 100n, 3, new Uint8Array(32)).length, 32);
  assert.notDeepEqual(batchLeaf(5n, 9, rt, 100n, 3, new Uint8Array(32)), batchLeaf(5n, 10, rt, 100n, 3, new Uint8Array(32)));
  assert.equal(measurementDigest('tdx', new Uint8Array(224)).length, 32);
  assert.throws(() => measurementDigest('snp', new Uint8Array(81)));
  const rd = reportData(PROGRAM, randomBytes(32));
  assert.equal(rd.length, 64); assert.ok(rd.slice(32).every(x => x === 0));
});

test('base58 matches known vectors', () => {
  assert.equal(b58(new Uint8Array(32)), '11111111111111111111111111111111');
  assert.equal(b58(fromB58('TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA')), 'TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA');
  assert.equal(fromB58('So11111111111111111111111111111111111111112').length, 32);
});

test('store paths are confined', () => {
  const k = newKey();
  assert.ok(isStorePath(batchPath(k.address, 12n, 'head.json')));
  assert.ok(!isStorePath(`${k.address}/12/../../etc`));
  assert.ok(!isStorePath('../x/1/head.json'));
  assert.throws(() => new DirStore(tmp()).file('/etc/passwd'));
});

test('batch: a good batch checks clean, every tamper is named', async () => {
  const store = new DirStore(tmp());
  const key = newKey();
  const sim = new SimNotary({ store, programId: PROGRAM, domain: DOMAIN, key, grade: 0 });
  const { head } = await sim.writeBatch(4n, 37, { afterSlot: 500n });
  const b = await readBatch(store, key.address, 4n);
  let c = checkBatch({ programId: PROGRAM, domain: DOMAIN, notary: key.address, seq: 4n, batch: b, notaryInfo: { grade: 0 }, onchain: { seq: 4n, root: head.root, size: 37, slot: 900n } });
  assert.deepEqual(c.problems, []);
  assert.ok(c.ok && equal(c.root, head.root) && c.ids.length === 37 && typeof c.ids[0] === "string");
  assert.equal(await readBatch(store, key.address, 5n), null);

  const codes = mut => { const x = { ...b, ...mut(b) }; return checkBatch({ programId: PROGRAM, domain: DOMAIN, notary: key.address, seq: 4n, batch: x, notaryInfo: { grade: 0 } }).problems.map(p => p.code); };
  // a swapped receipt: leaf, promise and root all disagree
  const recs = Buffer.from(b.receiptsRaw); recs[2 + 60] ^= 1;
  assert.ok(codes(() => ({ receiptsRaw: new Uint8Array(recs) })).includes('ROOT'));
  const pr = Buffer.from(b.promisesRaw); pr[64 * 5] ^= 1;
  assert.deepEqual(codes(() => ({ promisesRaw: new Uint8Array(pr) })), ['PROMISE_SIG']);
  assert.ok(codes(() => ({ promisesRaw: b.promisesRaw.slice(0, 64 * 36) })).includes('SIZE'));
  assert.ok(codes(() => ({ head: { ...b.head, head_sig: randomBytes(64) } })).includes('HEAD_SIG'));
  assert.ok(codes(() => ({ head: { ...b.head, root: randomBytes(32) } })).includes('HEAD_SIG'));
  assert.ok(codes(() => ({ receiptsRaw: null })).includes('DATA_MISSING'));
  assert.ok(codes(() => ({ issueRaw: null })).includes('DATA_MISSING'));
  const iss = Buffer.from(b.issueRaw); iss[8 * 3] ^= 1;
  assert.deepEqual(codes(() => ({ issueRaw: new Uint8Array(iss) })), ['PROMISE_SIG']);
  // issued after the batch landed: impossible for an honest notary
  assert.ok(checkBatch({ programId: PROGRAM, domain: DOMAIN, notary: key.address, seq: 4n, batch: b, onchain: { seq: 4n, root: head.root, size: 37, slot: 501n } }).problems.some(p => p.code === 'ISSUE_RANGE'));
  assert.ok(codes(() => ({ leavesRaw: b.leavesRaw.slice(32) })).includes('LEAVES_MISMATCH'));
  assert.ok(checkBatch({ programId: PROGRAM, domain: DOMAIN, notary: key.address, seq: 4n, batch: b, notaryInfo: { grade: 1 } }).problems.every(p => p.code === 'GRADE'));
  assert.ok(checkBatch({ programId: PROGRAM, domain: randomBytes(32), notary: key.address, seq: 4n, batch: b }).problems.some(p => p.code === 'HEAD_SIG'), 'A2-09: another cluster\'s domain');
  assert.ok(checkBatch({ programId: randomBytes(32), domain: DOMAIN, notary: key.address, seq: 4n, batch: b }).problems.some(p => p.code === 'HEAD_SIG'));
  assert.ok(checkBatch({ programId: PROGRAM, domain: DOMAIN, notary: key.address, seq: 4n, batch: b, onchain: { seq: 4n, root: randomBytes(32), size: 37 } }).problems.some(p => p.code === 'CHAIN_ROOT'));
  // a receipt that claims the wrong index, re-promised and re-rooted honestly otherwise
  const store2 = new DirStore(tmp());
  const sim2 = new SimNotary({ store: store2, programId: PROGRAM, domain: DOMAIN, key, grade: 0 });
  await sim2.writeBatch(9n, 5, { mutate: (i, r) => (i === 2 ? { ...r, leaf_index: 3 } : null) });
  const c2 = checkBatch({ programId: PROGRAM, domain: DOMAIN, notary: key.address, seq: 9n, batch: await readBatch(store2, key.address, 9n) });
  assert.deepEqual(c2.problems.map(p => [p.code, p.index]), [['RECEIPT_INDEX', 2]]);
});
