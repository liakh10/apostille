// Apostille audit: proof tests on the local chain (the program's quick build). Each test states the SECURE behaviour: it fails while
// its finding is open and passes once the fix holds on chain.
//   zsh audit/chain/chain.sh start && node --test --test-concurrency=1 audit/chain/ ; zsh audit/chain/chain.sh stop
import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { world, notaryKey, B, web3, PublicKey } from './world.mjs';

const W = await world();
const C = W.chain;
const params = await (async () => {
  await W.init();
  return W.setParams({ notary_delay: 2n, measurement_delay: 2n, max_merge_slots: 20n, cosign_window: 40n, epoch_batches: 2, close_delay: 2n, max_leaves: 8, fault_cap: 1_000_000_000n, fault_bps: 1000, batch_slots: 1n });
})();
const prover = await W.kp(5);
const transferIx = (from, to, lamports) => web3.SystemProgram.transfer({ fromPubkey: from.publicKey, toPubkey: new PublicKey(to), lamports });
const ok = (r, what) => assert.ok(r.ok, `${what}: ${r.code || r.err}`);

test('AP-24: a later self-fault does not shield an earlier substituted leaf (fault_seq goes down, verify refuses the leaf)', async () => {
  const N = await W.newNotary();
  const s = await W.slot();
  const promised = W.receipts(N, 0, 1, { afterSlot: s, over: () => ({ usage_in: 111 }) })[0];
  const swapped = W.receipts(N, 0, 1, { afterSlot: s, over: () => ({ usage_in: 222 }) })[0];
  const L = B.leafHash(promised);
  const promise = W.promise(N, 0, 0, L, s);
  const p0 = await W.post(N, 0, [swapped]); ok(p0.res, 'post seq 0 (with the substituted leaf)');
  const p1 = await W.post(N, 1, W.receipts(N, 1, 1, { afterSlot: s })); ok(p1.res, 'post seq 1');
  // the notary pre-empts: a head for seq 1 that contradicts the chain, proven from its own second wallet
  const fake = W.head(N, 1, 1, crypto.randomBytes(32), s, s);
  ok(await W.proveEquivocation(N, prover, 1, fake), 'self-proven equivocation at seq 1');
  assert.equal(String((await W.notary(N.key.pk)).fault_seq), '1');
  const om = await W.proveOmission(N, prover, { seq: 0, index: 0, leaf: L, issueSlot: s, other: p0.leaves[0], proof: [], promise });
  assert.ok(om.ok, `the omission at seq 0 can no longer be proven: ${om.code || om.err}`);
  assert.equal(String((await W.notary(N.key.pk)).fault_seq), '0', 'fault_seq did not move down to the omission');
  const v = await W.verify(N, swapped, []);
  assert.ok(!v.ok, 'verify still accepts the substituted leaf at seq 0');
  assert.equal(v.code, 'FaultedBatch', `refused for another reason: ${v.code}`);
});

test('AP-14: a self-fault by a fresh notary never shrinks the Fidelity Fund', async () => {
  await W.send([transferIx(W.admin, W.pool(2), 5_000_000_000)], [W.admin]);
  const N = await W.newNotary();
  const s = await W.slot();
  const p0 = await W.post(N, 0, W.receipts(N, 0, 1, { afterSlot: s })); ok(p0.res, 'post');
  const before = await W.lamports(W.pool(2));
  const self = await W.kp(1);
  const pBefore = await W.lamports(self.publicKey);
  ok(await W.proveEquivocation(N, self, 0, W.head(N, 0, 1, crypto.randomBytes(32), s, s)), 'self-proven equivocation');
  const after = await W.lamports(W.pool(2));
  assert.ok(after >= before, `fund ${before} -> ${after}`);
  assert.ok((await W.lamports(self.publicKey)) <= pBefore, 'the self-prover gained lamports');
});

test('AP-01: a promise signed for another program id is not fault evidence here', async () => {
  const N = await W.newNotary();
  const s = await W.slot();
  const p0 = await W.post(N, 0, W.receipts(N, 0, 1, { afterSlot: s })); ok(p0.res, 'post');
  const labLeaf = crypto.randomBytes(32);
  const other = new PublicKey(crypto.randomBytes(32));
  const promise = W.promise(N, 0, 0, labLeaf, s, other);
  const r = await W.proveOmission(N, prover, { seq: 0, index: 0, leaf: labLeaf, issueSlot: s, other: p0.leaves[0], proof: [], promise });
  assert.ok(!r.ok, 'a promise made for another deployment faulted this notary');
  assert.equal(r.code, 'WrongMessage', `refused for another reason: ${r.code || r.err}`);
  // audit2 A2-09: the same program id on another cluster (a devnet rehearsal) is another deployment too
  const devnet = W.promise(N, 0, 0, labLeaf, s, W.program, crypto.randomBytes(32));
  const r2 = await W.proveOmission(N, prover, { seq: 0, index: 0, leaf: labLeaf, issueSlot: s, other: p0.leaves[0], proof: [], promise: devnet });
  assert.equal(r2.code, 'WrongMessage', `a promise from another cluster: ${r2.code || r2.err}`);
  assert.equal((await W.notary(N.key.pk)).status, 1);
});

test('AP-02: a call that ran long (after_slot far behind) is not late when its batch lands within max_merge of the issue slot', async () => {
  const N = await W.newNotary();
  const s = await W.slot();
  const rc = W.receipts(N, 0, 1, { afterSlot: Math.max(0, s - 5000) });
  const L = B.leafHash(rc[0]);
  const promise = W.promise(N, 0, 0, L, s);
  ok((await W.post(N, 0, rc)).res, 'post');
  await W.waitSlot(s + Number(params.max_merge_slots) + 2);
  const r = await W.proveLate(N, prover, { seq: 0, index: 0, leaf: L, issueSlot: s, promise });
  assert.ok(!r.ok, 'an honest long call was proven late');
  assert.equal(r.code, 'NoFault', `refused for another reason: ${r.code || r.err}`);
});

test('AP-03: a promise over a future slot is a provable fault', async () => {
  const N = await W.newNotary();
  const s = await W.slot();
  const L = crypto.randomBytes(32);
  const r = await W.proveLate(N, prover, { seq: 0, index: 0, leaf: L, issueSlot: s + 100_000, promise: W.promise(N, 0, 0, L, s + 100_000) });
  ok(r, 'future-dated promise');
});

test('P1: an Ed25519 instruction whose offsets name another instruction is refused even though the precompile accepts it', async () => {
  const N = await W.newNotary();
  const s = await W.slot();
  const p0 = await W.post(N, 0, W.receipts(N, 0, 1, { afterSlot: s })); ok(p0.res, 'post');
  const L = crypto.randomBytes(32);
  const promise = W.promise(N, 0, 0, L, s);
  const ed = W.ed(N.key.publicKey, promise.msg, promise.sig);
  ed.data = Buffer.from(ed.data);
  for (const at of [4, 8, 14]) ed.data.writeUInt16LE(0, at); // signature/key/message instruction index = 0 (this one, by number)
  const ix = C.ix('prove_omission', { seq: 0n, index: 0, leaf: L, issue_slot: BigInt(s), other: p0.leaves[0], proof: [] }, W.faultAccounts(N, prover));
  const r = await W.try([ed, ix], [prover]);
  assert.ok(!r.ok, 'accepted an Ed25519 layout that points by index');
  assert.ok(/BadSignatureLayout/.test(r.code || r.err + JSON.stringify(r.logs)), `refused for another reason: ${r.code || r.err}`);
});

test('P2: a proof of another leaf at another index does not fault an honest notary', async () => {
  const N = await W.newNotary();
  const s = await W.slot();
  const rc = W.receipts(N, 0, 2, { afterSlot: s });
  const p0 = await W.post(N, 0, rc); ok(p0.res, 'post');
  const promise = W.promise(N, 0, 0, p0.leaves[0], s);
  const proof1 = B.inclusionProof(1, p0.leaves);
  const r = await W.proveOmission(N, prover, { seq: 0, index: 0, leaf: p0.leaves[0], issueSlot: s, other: p0.leaves[1], proof: proof1, promise });
  assert.ok(!r.ok, 'an honest notary was faulted with a proof for index 1');
  assert.equal(r.code, 'BadProof', `refused for another reason: ${r.code || r.err}`);
});

async function openTab(owner, id, minGrade) {
  const tab = C.tabPda(owner.publicKey, id);
  const r = await W.try([C.ix('open_tab', { id: BigInt(id), deposit: 100_000_000n, session_key_hash: Buffer.alloc(32, 9), daily_cap: 50_000_000n, min_grade: minGrade },
    { owner: owner.publicKey, config: C.configPda, tab, system_program: web3.SystemProgram.programId })], [owner]);
  ok(r, 'open_tab');
  return tab;
}
async function settle(N, tab, paid, payer = prover) {
  const t = await C.decoded('Tab', tab);
  const msg = B.settleMsg(W.program, W.domain, tab, t.opened_slot, paid, 0, 0, 0, Buffer.alloc(32));
  const ix = C.ix('settle', { paid_calls: BigInt(paid), exempt_calls: 0n, tokens_in: 0n, tokens_out: 0n, meter_root: Buffer.alloc(32) },
    { config: C.configPda, notary: N.pda, tab, witness_pool: W.pool(1), fidelity: W.pool(2), treasury: W.pool(3), instructions: web3.SYSVAR_INSTRUCTIONS_PUBKEY });
  return { r: await W.try([W.ed(N.key.publicKey, msg, N.key.sign(msg)), ix], [payer]), msg, sig: N.key.sign(msg), ix };
}

test('AP-11: a Grade B notary cannot settle a tab that asked for Grade A', async () => {
  const N = await W.newNotary();
  const owner = await W.kp(2);
  const control = await openTab(owner, 1, 0);
  ok((await settle(N, control, 3)).r, 'control: Grade B settles a tab that allows B');
  const tabA = await openTab(owner, 2, 1);
  const { r } = await settle(N, tabA, 3);
  assert.ok(!r.ok, 'a Grade B notary settled a min_grade A tab');
  assert.equal(r.code, 'BadGrade', `refused for another reason: ${r.code || r.err}`);
});

test('AP-12: a settle signed for a closed tab does not bill the tab reopened under the same id', async () => {
  const N = await W.newNotary();
  const owner = await W.kp(2);
  const tab = await openTab(owner, 5, 0);
  const old = await settle(N, tab, 2);
  ok(old.r, 'settle on the first tab');
  ok(await W.try([C.ix('request_close', {}, { owner: owner.publicKey, config: C.configPda, tab })], [owner]), 'request_close');
  await W.waitSlot((await W.slot()) + Number(params.close_delay) + 2);
  ok(await W.try([C.ix('close_tab', {}, { config: C.configPda, tab, owner: owner.publicKey })], [prover]), 'close_tab');
  await openTab(owner, 5, 0);
  const replay = await W.try([W.ed(N.key.publicKey, old.msg, old.sig), old.ix], [prover]);
  assert.ok(!replay.ok, 'the old tab\'s signed settle billed the reopened tab');
  assert.equal(replay.code, 'WrongMessage', `refused for another reason: ${replay.code || replay.err}`);
});

test('AP-26: one owner\'s witnesses cosigning back-to-back full batches earn no more than the witness share this notary settled', async () => {
  const N = await W.newNotary();
  await W.send([transferIx(W.admin, W.pool(1), 5_000_000_000)], [W.admin]); // a full pool this notary never paid into
  const owner = await W.kp(1);
  const wits = [];
  for (let i = 0; i < 3; i++) {
    const k = await W.kp(1);
    ok(await W.try([C.ix('register_witness', { owner: owner.publicKey, bond: BigInt((await W.config()).params.witness_bond) }, { key: k.publicKey, config: C.configPda, witness: C.witnessPda(k.publicKey), system_program: web3.SystemProgram.programId })], [k]), 'register witness');
    wits.push(k);
  }
  const before = new Map();
  for (const k of wits) before.set(k.publicKey.toBase58(), 0n);
  const s = await W.slot();
  for (let seq = 0; seq < 3; seq++) {
    const rc = W.receipts(N, seq, params.max_leaves, { afterSlot: s });
    const p = await W.post(N, seq, rc);
    if (!p.res.ok) break;
    const seed = await W.cosignSeed(N, seq);
    for (const k of wits) {
      const i = B.sampleIndex(seed, p.root, k.publicKey, rc.length);
      ok(await W.try([W.cosignIx(N, k, seq, rc[i], B.inclusionProof(i, p.leaves))], [k]), `cosign ${seq}`);
    }
  }
  let paid = 0n, cosigns = 0;
  for (const k of wits) { const w = await C.witness(k.publicKey); paid += BigInt(w.earned); cosigns += Number(w.cosigns); }
  assert.ok(cosigns >= 3, `only ${cosigns} cosigns landed: the scenario did not run`);
  assert.equal(paid, 0n, `witnesses of one owner took ${paid} lamports from batches of a notary that settled nothing`);
});

test('AP-04: verify returns the registered grade and refuses a Grade B notary\'s leaf whose flags claim Grade A', async () => {
  const N = await W.newNotary();
  const s = await W.slot();
  const rc = W.receipts(N, 0, 2, { afterSlot: s, over: i => ({ flags: 2 | (i === 1 ? B.gradeBits(1) : 0) }) });
  const p = await W.post(N, 0, rc); ok(p.res, 'post');
  const good = await W.verify(N, rc[0], B.inclusionProof(0, p.leaves));
  assert.ok(good.ok, `control verify: ${good.code}`);
  assert.equal(good.result.grade, 0);
  const claimed = await W.verify(N, rc[1], B.inclusionProof(1, p.leaves));
  assert.ok(!claimed.ok, 'a leaf claiming Grade A verified under a Grade B notary');
  assert.equal(claimed.code, 'GradeAboveNotary');
});

test('AP-15: fresh witnesses of one owner cannot vouch a Grade A notary into activation', async () => {
  const digest = crypto.randomBytes(32);
  ok(await W.try([C.ix('propose_measurement', { digest, platform: 1, source_commit: Buffer.alloc(20, 1), build_hash: Buffer.alloc(32, 2) },
    { admin: W.admin.publicKey, config: C.configPda, measurement: C.measurementPda(digest), system_program: web3.SystemProgram.programId })], [W.admin]), 'propose_measurement');
  await W.waitSlot((await W.slot()) + 4);
  ok(await W.try([C.ix('activate_measurement', {}, { measurement: C.measurementPda(digest) })], [W.admin]), 'activate_measurement');
  const key = notaryKey();
  const space = (await C.info((await W.notary((await W.newNotary()).key.pk)).batch_log)).data.length;
  const log = web3.Keypair.generate();
  const rent = await W.chain.conn.getMinimumBalanceForRentExemption(space);
  ok(await W.try([web3.SystemProgram.createAccount({ fromPubkey: W.admin.publicKey, newAccountPubkey: log.publicKey, lamports: rent, space, programId: W.program }),
    C.ix('propose_notary', { key: key.pk, grade: 1, measurement: digest, quote_hash: Buffer.alloc(32, 3), ops_payer: W.admin.publicKey },
      { admin: W.admin.publicKey, config: C.configPda, notary: C.notaryPda(key.pk), batch_log: log.publicKey, measurement: C.measurementPda(digest), system_program: web3.SystemProgram.programId })], [W.admin, log]), 'propose Grade A notary');
  const owner = await W.kp(1);
  const cfg = await W.config();
  let vouched = 0;
  for (let i = 0; i < 4; i++) {
    const k = await W.kp(3);
    ok(await W.try([C.ix('register_witness', { owner: owner.publicKey, bond: BigInt(cfg.params.vouch_weight_cap) }, { key: k.publicKey, config: C.configPda, witness: C.witnessPda(k.publicKey), system_program: web3.SystemProgram.programId })], [k]), 'register');
    const v = await W.try([C.ix('vouch_notary', {}, { key: k.publicKey, config: C.configPda, witness: C.witnessPda(k.publicKey), notary: C.notaryPda(key.pk) })], [k]);
    if (v.ok) vouched++;
  }
  await W.waitSlot((await W.slot()) + 4);
  const act = await W.try([C.ix('activate_notary', {}, { config: C.configPda, notary: C.notaryPda(key.pk), measurement: C.measurementPda(digest) })], [W.admin]);
  assert.ok(!act.ok, `a Grade A notary went active on ${vouched} vouches by fresh witnesses of one owner`);
});

test('AP-16: no cosign before the seed slot passes, and the sample comes from that slot\'s hash', async () => {
  const N = await W.newNotary();
  const s = await W.slot();
  const rc = W.receipts(N, 0, params.max_leaves, { afterSlot: s });
  const p = await W.post(N, 0, rc); ok(p.res, 'post');
  const k = await W.kp(1);
  ok(await W.try([C.ix('register_witness', { owner: k.publicKey, bond: BigInt((await W.config()).params.witness_bond) }, { key: k.publicKey, config: C.configPda, witness: C.witnessPda(k.publicKey), system_program: web3.SystemProgram.programId })], [k]), 'register');
  const early = await W.try([W.cosignIx(N, k, 0, rc[0], B.inclusionProof(0, p.leaves))], [k]);
  assert.ok(!early.ok, 'cosigned before the seed slot existed');
  const seed = await W.cosignSeed(N, 0);
  const i = B.sampleIndex(seed, p.root, k.publicKey, rc.length);
  const wrong = (i + 1) % rc.length;
  const w = await W.try([W.cosignIx(N, k, 0, rc[wrong], B.inclusionProof(wrong, p.leaves))], [k]);
  assert.equal(w.code, 'WrongSample', `a leaf other than the seeded sample: ${w.code || w.err}`);
  ok(await W.try([W.cosignIx(N, k, 0, rc[i], B.inclusionProof(i, p.leaves))], [k]), 'the seeded sample cosigns');
});

test('AP-31: the example bounty pays only a signing claimer whose own tab paid the sealed call', async () => {
  const { IdlCoder } = await import('../../log/lib/idl.mjs');
  const fs = await import('node:fs');
  const { RUN } = await import('./world.mjs');
  const cidl = JSON.parse(fs.readFileSync(`${RUN}/consumer.json`, 'utf8'));
  const cc = new IdlCoder(cidl);
  const CID = new PublicKey(cidl.address);
  const cix = (name, args, accounts) => { const { data, keys } = cc.instruction(name, args, accounts); return new web3.TransactionInstruction({ programId: CID, data: Buffer.from(data), keys: keys.map(k => ({ ...k, pubkey: new PublicKey(k.pubkey) })) }); };
  const N = await W.newNotary();
  const victim = await W.kp(2), thief = await W.kp(2), creator = await W.kp(3);
  const vTab = await openTab(victim, 31, 0), tTab = await openTab(thief, 31, 0);
  const salt = crypto.randomBytes(32);
  const req = Buffer.from('{"model":"claude-haiku-5-5","temperature":0}');
  const resp = Buffer.from('{"content":[{"text":"VERDICT: YES","type":"text"}]}');
  const request = B.sha256('APOSTILLE-REQ-1', salt, req), response = B.sha256('APOSTILLE-RESP-1', salt, resp);
  const s = await W.slot();
  const rc = W.receipts(N, 0, 1, { afterSlot: s, over: () => ({ tab: vTab, request_commit: request, response_commit: response }) });
  const p = await W.post(N, 0, rc); ok(p.res, 'post');
  const bounty = PublicKey.findProgramAddressSync([Buffer.from('bounty'), creator.publicKey.toBuffer(), Buffer.from(new BigUint64Array([7n]).buffer)], CID)[0];
  const open = { id: 7n, model_hash: B.sha256(Buffer.from('claude-haiku-5-5')), min_grade: 0, min_witnesses: 0, request_commit: request, lamports: 100_000_000n };
  if (cidl.instructions.find(i => i.name === 'open_bounty').args.some(x => x.name === 'verdict')) open.verdict = Buffer.from('VERDICT: YES');
  ok(await W.try([cix('open_bounty', open, { creator: creator.publicKey, bounty, system_program: web3.SystemProgram.programId })], [creator]), 'open_bounty');
  const staged = new Set();
  const stage = async who => {
    const st = PublicKey.findProgramAddressSync([Buffer.from('stage'), who.publicKey.toBuffer(), bounty.toBuffer()], CID)[0];
    if (!staged.has(st.toBase58())) {
      const data = Buffer.concat([req, resp]);
      ok(await W.try([cix('stage_open', { len: data.length, request_len: req.length }, { claimer: who.publicKey, bounty, stage: st, system_program: web3.SystemProgram.programId }),
        cix('stage_write', { offset: 0, bytes: data }, { claimer: who.publicKey, stage: st })], [who]), 'stage');
      staged.add(st.toBase58());
    }
    return st;
  };
  const claim = async (claimer, tab) => W.try([cix('claim', { receipt: rc[0], proof: [], epoch_proof: null, salt },
    { claimer: claimer.publicKey, tab, bounty, stage: await stage(claimer), creator: creator.publicKey, apostille: W.program, config: C.configPda, notary: N.pda, batch_log: N.batchLog, epoch: null })], [claimer]);
  const a = await claim(thief, tTab);
  assert.ok(!a.ok, 'a thief with its own tab took the bounty with the victim\'s receipt');
  const b = await claim(thief, vTab);
  assert.ok(!b.ok, 'a thief naming the victim\'s tab took the bounty');
  ok(await claim(victim, vTab), 'the claimer whose tab paid the call');
});

test('AP-34: the example bounty refuses a sealed answer whose verdict is not the expected one', async () => {
  const { IdlCoder } = await import('../../log/lib/idl.mjs');
  const fs = await import('node:fs');
  const { RUN } = await import('./world.mjs');
  const cidl = JSON.parse(fs.readFileSync(`${RUN}/consumer.json`, 'utf8'));
  const cc = new IdlCoder(cidl);
  const CID = new PublicKey(cidl.address);
  const cix = (name, args, accounts) => { const { data, keys } = cc.instruction(name, args, accounts); return new web3.TransactionInstruction({ programId: CID, data: Buffer.from(data), keys: keys.map(k => ({ ...k, pubkey: new PublicKey(k.pubkey) })) }); };
  const N = await W.newNotary();
  const victim = await W.kp(2), thief = await W.kp(2), creator = await W.kp(3);
  const vTab = await openTab(victim, 34, 0), tTab = await openTab(thief, 34, 0);
  const salt = crypto.randomBytes(32);
  const req = Buffer.from('{"model":"claude-haiku-5-5","temperature":0}');
  const resp = Buffer.from('{"content":[{"text":"VERDICT: NO","type":"text"}]}');
  const request = B.sha256('APOSTILLE-REQ-1', salt, req), response = B.sha256('APOSTILLE-RESP-1', salt, resp);
  const s = await W.slot();
  const rc = W.receipts(N, 0, 1, { afterSlot: s, over: () => ({ tab: vTab, request_commit: request, response_commit: response }) });
  const p = await W.post(N, 0, rc); ok(p.res, 'post');
  const bounty = PublicKey.findProgramAddressSync([Buffer.from('bounty'), creator.publicKey.toBuffer(), Buffer.from(new BigUint64Array([34n]).buffer)], CID)[0];
  const open = { id: 34n, model_hash: B.sha256(Buffer.from('claude-haiku-5-5')), min_grade: 0, min_witnesses: 0, request_commit: request, lamports: 100_000_000n };
  if (cidl.instructions.find(i => i.name === 'open_bounty').args.some(x => x.name === 'verdict')) open.verdict = Buffer.from('VERDICT: YES');
  ok(await W.try([cix('open_bounty', open, { creator: creator.publicKey, bounty, system_program: web3.SystemProgram.programId })], [creator]), 'open_bounty');
  const staged = new Set();
  const stage = async who => {
    const st = PublicKey.findProgramAddressSync([Buffer.from('stage'), who.publicKey.toBuffer(), bounty.toBuffer()], CID)[0];
    if (!staged.has(st.toBase58())) {
      const data = Buffer.concat([req, resp]);
      ok(await W.try([cix('stage_open', { len: data.length, request_len: req.length }, { claimer: who.publicKey, bounty, stage: st, system_program: web3.SystemProgram.programId }),
        cix('stage_write', { offset: 0, bytes: data }, { claimer: who.publicKey, stage: st })], [who]), 'stage');
      staged.add(st.toBase58());
    }
    return st;
  };
  const claim = async (claimer, tab) => W.try([cix('claim', { receipt: rc[0], proof: [], epoch_proof: null, salt },
    { claimer: claimer.publicKey, tab, bounty, stage: await stage(claimer), creator: creator.publicKey, apostille: W.program, config: C.configPda, notary: N.pda, batch_log: N.batchLog, epoch: null })], [claimer]);
  const r = await claim(victim, vTab);
  assert.ok(!r.ok, 'a sealed NO was paid as a YES');
  assert.equal(r.code, 'NoVerdict', `refused for another reason: ${r.code || r.err}`);
});

test('AP-30: init_config passes on this build with the launch parameters (the suite set up from them)', async () => {
  const c = await W.config();
  assert.ok(c && c.params, 'no Config account: init_config failed');
});
