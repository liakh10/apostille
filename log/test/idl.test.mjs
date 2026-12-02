import test from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { IdlCoder } from '../lib/idl.mjs';
import { loadIdl, Chain, parseBatchLog, slotHashFrom } from '../lib/chain.mjs';
import { sha256, b58, u32le, u64le, concat } from '../lib/bytes.mjs';

let idl = null;
try { idl = loadIdl(); } catch { /* no build yet */ }

test('idl coder: instruction data = discriminator ‖ borsh args, accounts in IDL order with flags', { skip: !idl && 'no program IDL yet' }, () => {
  const c = new IdlCoder(idl);
  const root = randomBytes(32);
  const notary = b58(randomBytes(32)), log = b58(randomBytes(32));
  const ch = new Chain({ rpc: 'http://127.0.0.1:1', idl });
  const ixs = ch.postBatchIxs({ notary, payer: notary, head: { seq: 7n, root, size: 9, first_after_slot: 100n, last_after_slot: 120n, head_sig: randomBytes(64) }, headMessage: randomBytes(140), batchLog: log });
  const ix = ixs.at(-1);
  const disc = sha256('global:post_batch').slice(0, 8);
  assert.deepEqual(new Uint8Array(ix.data), concat(disc, u64le(7), root, u32le(9), u64le(100), u64le(120)));
  assert.equal(ixs.length, ch.postBatchByHead ? 2 : 1);
  assert.ok(ix.keys.some(k => k.pubkey.toBase58() === ch.notaryPda(notary).toBase58() && k.isWritable));
  // every instruction the verifier part sends encodes
  ch.cosignIx({ witness: notary, notary, seq: 1n, receipt: randomBytes(300), proof: [randomBytes(32)], batchLog: log });
  ch.foldEpochIx({ payer: notary, notary, n: 0n, batchLog: log });
  ch.registerWitnessIx({ key: notary, owner: notary, bond: 1n });
  ch.vouchNotaryIx({ witness: notary, notary });
  const sig = randomBytes(64);
  const pm135 = randomBytes(135);
  const [ed, pr] = ch.proveOmissionIxs({ prover: notary, recipient: notary, notary, batchLog: log, seq: 1n, index: 0, leaf: root, issueSlot: 5n, other: root, proof: [], promiseMsg: pm135, promiseSig: sig });
  assert.equal(ed.programId.toBase58(), 'Ed25519SigVerify111111111111111111111111111');
  assert.equal(ed.data.length, 112 + 135);
  assert.equal(pr.keys.at(-2).pubkey.toBase58(), 'Sysvar1nstructions1111111111111111111111111');
  ch.proveLateIxs({ prover: notary, recipient: notary, notary, batchLog: log, seq: 1n, index: 0, leaf: root, issueSlot: 5n, promiseMsg: pm135, promiseSig: sig });
  ch.activateNotaryIx({ notary, measurement: new Uint8Array(32) });
  const oldIx = ch.proveOmissionIxs({ prover: notary, recipient: notary, notary, batchLog: log, seq: 1n, index: 0, leaf: root, issueSlot: 5n, other: root, proof: [], promiseMsg: pm135, promiseSig: sig,
    old: { root, size: 3, posted_slot: 9n, cosigns: 1, signers_hash: root, path: [root] }, epoch: ch.epochPda(notary, 0n) })[1];
  assert.equal(oldIx.keys.at(-1).pubkey.toBase58(), ch.epochPda(notary, 0n).toBase58());
  assert.equal(pr.keys.at(-1).pubkey.toBase58(), ch.program.toBase58(), 'no epoch: the program id stands in');
  const eq = ch.proveEquivocationIxs({ prover: notary, recipient: notary, notary, batchLog: log, seq: 1n, heads: [{ size: 3, root, first_after_slot: 1n, last_after_slot: 2n, msg: randomBytes(140), sig }, { size: 4, root, first_after_slot: 1n, last_after_slot: 2n, msg: randomBytes(140), sig }] });
  assert.equal(eq.length, 3);
});

test('idl coder: events decode from "Program data:" logs, nested CPI callers are named', { skip: !idl && 'no program IDL yet' }, () => {
  const ch = new Chain({ rpc: 'http://127.0.0.1:1', idl });
  const c = ch.coder;
  const ev = idl.events.find(e => e.name === 'BatchPosted');
  const notary = randomBytes(32), root = randomBytes(32);
  const data = concat(Uint8Array.from(ev.discriminator), notary, u64le(5), root, u32le(3), u64le(10), u64le(12), u64le(40));
  const verified = idl.events.find(e => e.name === 'Verified');
  const vdata = concat(Uint8Array.from(verified.discriminator), notary, u64le(5), root, Uint8Array.of(0));
  const P = ch.program.toBase58(), C = 'HEP4psQTmkaLoG4DRwcnFAGHET5y4Teeni21u2FoWxYz';
  const logs = [`Program ${P} invoke [1]`, `Program data: ${Buffer.from(data).toString('base64')}`, `Program ${P} success`,
    `Program ${C} invoke [1]`, `Program ${P} invoke [2]`, `Program data: ${Buffer.from(vdata).toString('base64')}`, `Program ${P} success`, `Program ${C} success`];
  const evs = ch.events(logs);
  assert.deepEqual(evs.map(e => [e.name, e.caller]), [['BatchPosted', null], ['Verified', C]]);
  assert.equal(evs[0].data.seq, 5n);
  assert.equal(evs[0].data.notary, b58(notary));
  assert.equal(c.event(randomBytes(40)), null);
});

test('slotHashFrom: the oldest held slot at or after the target, null when none reaches it', () => {
  const entries = [[110n, 1], [108n, 2], [105n, 3], [101n, 4]]; // newest first, 106-107 and 109 skipped
  const d = new Uint8Array(8 + 40 * entries.length);
  d.set(u64le(entries.length), 0);
  entries.forEach(([s, h], i) => { d.set(u64le(s), 8 + 40 * i); d.fill(h, 16 + 40 * i, 48 + 40 * i); });
  assert.equal(slotHashFrom(d, 105n)[0], 3);
  assert.equal(slotHashFrom(d, 106n)[0], 2);
  assert.equal(slotHashFrom(d, 110n)[0], 1);
  assert.equal(slotHashFrom(d, 111n), null);
  assert.equal(slotHashFrom(d, 90n), null, 'the target fell out of the sysvar');
});

test('BatchLog raw layout: entries and cosigner sets by seq', () => {
  const ring = 16, cring = 8;
  const d = new Uint8Array(8 + 64 + ring * 96 + cring * 120);
  const notary = randomBytes(32);
  d.set(notary, 8); d.set(u32le(ring), 40); d.set(u32le(cring), 44);
  const at = 72 + (21 % ring) * 96, root = randomBytes(32);
  d.set(u64le(21), at); d.set(root, at + 8); d.set(u32le(5), at + 40); d[at + 44] = 2; d[at + 45] = 1; d.set(u64le(999), at + 48); d.set(root, at + 56); d.set(u64le(7777), at + 88);
  const cat = 72 + ring * 96 + (21 % cring) * 120;
  d.set(u64le(21), cat); d.set(u32le(4), cat + 8); d.set(u32le(9), cat + 12); d[cat + 72] = 2; d.set(root, cat + 88);
  const p = parseBatchLog(d);
  assert.equal(p.notary, b58(notary));
  const e = p.entry(21n);
  assert.equal(e.size, 5); assert.equal(e.posted_slot, 999n); assert.deepEqual(e.signers_hash, Uint8Array.from(root)); assert.equal(e.bond_sum, 7777n); assert.deepEqual(e.root, Uint8Array.from(root));
  assert.equal(p.entry(5n), null);
  assert.deepEqual(p.cosigners(21n).signers, [4, 9]); assert.deepEqual(p.cosigners(21n).seed, Uint8Array.from(root));
  assert.equal(p.cosigners(13n), null);
});
