// The program owns the bytes (CONTRACT §3): every gateway encoder is checked against program/test/vectors.json byte for byte,
// signatures included (Ed25519 is deterministic, so signing the vector message with the vector seed must give the vector signature).
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import * as R from '../src/receipt.mjs';
import { root, proof, verifyProof } from '../src/merkle.mjs';
import { b58decode } from '../src/b58.mjs';
import { settleMessage } from '../src/meter.mjs';
import { findProgramAddress, isOnCurve } from '../src/chain.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const FILE = process.env.APOSTILLE_PROGRAM_VECTORS || path.resolve(here, '../../program/test/vectors.json');
const V = fs.existsSync(FILE) ? JSON.parse(fs.readFileSync(FILE, 'utf8')) : null;
const opts = { skip: V ? false : `no ${FILE}` };
const H = h => Buffer.from(h, 'hex');
const toFields = f => {
  const o = {};
  for (const [k, v] of Object.entries(f)) o[k] = typeof v === 'string' && /^[0-9a-f]{64}$/.test(v) && !k.startsWith('model') ? H(v) : v;
  return o;
};

test('program vectors: receipts encode to the same bytes and leaves; decode round-trips', opts, () => {
  assert.equal(V.receipt_fixed_length, 277);
  for (const r of V.batch.receipts) {
    const b = R.encodeReceipt(toFields(r.fields));
    assert.equal(b.toString('hex'), r.bytes, r.label);
    assert.equal(b.length, r.length);
    assert.equal(R.leafOf(b).toString('hex'), r.leaf, r.label);
    assert.deepEqual(R.encodeReceipt(R.decodeReceipt(b)), b);
  }
  assert.deepEqual(Object.fromEntries(Object.entries(R.FLAG)), { streamed: V.flags.streamed, salted: V.flags.salted, published: V.flags.published, upstreamError: V.flags.upstream_error, exempt: V.flags.exempt, x402: V.flags.x402 });
});

test('program vectors: batch root, proofs, trees', opts, () => {
  const leaves = V.batch.receipts.map(r => H(r.leaf));
  assert.equal(root(leaves).toString('hex'), V.batch.root);
  for (const p of V.batch.proofs) {
    assert.deepEqual(proof(leaves, p.leaf_index).map(x => x.toString('hex')), p.proof);
    assert.ok(verifyProof(leaves[p.leaf_index], p.leaf_index, leaves.length, p.proof.map(H), H(V.batch.root)));
  }
  for (const t of V.trees) {
    const L = t.leaves.map(H);
    assert.equal(root(L).toString('hex'), t.root, `size ${t.size}`);
    t.proofs.forEach((p, i) => assert.deepEqual(proof(L, i).map(x => x.toString('hex')), p));
  }
});

test('program vectors: promise (167 B) and head (172 B) messages and signatures = vectors.json (A2-09 domain)', opts, () => {
  const domain = H(V.domain.hex);
  const k = R.privateKeyFromSeed(H(V.keys.notary.seed));
  assert.equal(R.rawPublicKey(k).toString('hex'), V.keys.notary.public_hex);
  const leaves = V.batch.receipts.map(r => H(r.leaf));
  for (const p of V.batch.promises) {
    const msg = R.promiseMessage({ programId: b58decode(V.program_id), domain, notary: H(V.batch.notary), seq: BigInt(V.batch.seq), index: p.leaf_index, leaf: leaves[p.leaf_index], issueSlot: BigInt(p.issue_slot) });
    assert.equal(msg.length, p.length);
    assert.equal(msg.toString('hex'), p.msg);
    assert.equal(R.sign(k, msg).toString('hex'), p.sig);
  }
  const programId = b58decode(V.program_id);
  assert.equal(programId.toString('hex'), V.program_id_hex);
  assert.equal(b58decode(V.domain.genesis_b58).toString('hex'), V.domain.hex);
  assert.equal(V.tags.promise.ascii, 'APOSTILLE-PROMISE-2');
  for (const h of [V.batch.head, V.batch.conflicting_head]) {
    const msg = R.headMessage({ programId, domain, notary: H(V.batch.notary), seq: BigInt(V.batch.seq), size: h.size, root: H(h.root), firstAfterSlot: BigInt(h.first_after_slot), lastAfterSlot: BigInt(h.last_after_slot) });
    assert.equal(msg.length, h.length ?? 172);
    assert.equal(msg.toString('hex'), h.msg);
    assert.equal(R.sign(k, msg).toString('hex'), h.sig);
  }
});

test('program vectors: notary report_data (CONTRACT §5)', opts, () => {
  const rd = R.notaryReportData(b58decode(V.notary_report_data.program_id), H(V.notary_report_data.notary));
  assert.equal(rd.subarray(0, 32).toString('hex'), V.notary_report_data.report_data);
  assert.deepEqual(rd.subarray(32), Buffer.alloc(32));
});

test('program vectors: settle (186 B) and reserve (131 B) messages and signatures; tab PDA', opts, () => {
  const k = R.privateKeyFromSeed(H(V.keys.notary.seed));
  const st = V.settle;
  const msg = settleMessage({ programId: b58decode(V.program_id), domain: H(V.domain.hex), tab: b58decode(st.tab_b58), generation: BigInt(st.generation), paid: BigInt(st.paid_calls), exempt: BigInt(st.exempt_calls), tokensIn: BigInt(st.tokens_in), tokensOut: BigInt(st.tokens_out), meterRoot: H(st.meter_root) });
  assert.equal(msg.length, st.length);
  assert.equal(msg.toString('hex'), st.msg);
  assert.equal(R.sign(k, msg).toString('hex'), st.sig);
  // reserve message (A2-04/A2-16)
  const rv = V.reserve;
  const rmsg = R.reserveMessage({ programId: b58decode(V.program_id), domain: H(V.domain.hex), tab: b58decode(rv.tab_b58), generation: BigInt(rv.generation), reserved: BigInt(rv.reserved) });
  assert.equal(rmsg.length, rv.length);
  assert.equal(rmsg.toString('hex'), rv.msg);
  assert.equal(R.sign(k, rmsg).toString('hex'), rv.sig);
  const owner = H(V.keys.tab_owner.public_hex);
  const [pda] = findProgramAddress([Buffer.from('tab'), owner, Buffer.alloc(8)], b58decode(V.program_id));
  assert.deepEqual(pda, b58decode(V.tab.address_b58));
  assert.equal(isOnCurve(pda), false);
  assert.equal(R.sha256(H(V.keys.tab_session.public_hex)).toString('hex'), V.tab.session_key_hash);
});
