#!/usr/bin/env node
/* The CPI examples on a local chain (examples/test/chain.sh start first). A Grade B lab notary (the verifier part's DrillKit and
   SimNotary write the log store exactly as the gateway does; the batcher posts the signed head) issues receipts whose
   response_commit covers a staged response; then:
     treasury  init → deposit → propose → a sealed APPROVE answer → execute pays the recipient once; wrong amount, a stale decision,
               another model, a replay and the wrong recipient all fail
     resolver  a published receipt of a cut stream (upstream_error, model string present) counts, opens as unclear and blocks the
               caller's next sample (A2-22 residual); only published receipts count (A2-22): the caller opens its later YES, a third party shows the earlier receipt with no
               text (contest), no finalize while it is unopened, the third party opens it from the public text → NO is final;
               a fixed question → a later YES is recorded → an answer to another request is refused → an earlier NO replaces it →
               a later one cannot → finalize only after the challenge window → final answer NO; a second question whose answer's
               notary is faulted inside the window (prove_omission) is voided at finalize through the notary_status CPI and reopens
     sdk       decodeVerifyResult (version 2) and decodeNotaryStatus (version 1) on the program's real return data, verifyOnChain on the
               real accounts (before and after the fault)
   Prints a JSON report; exit 1 on any failed expectation. Keys live in the run dir (public keys only are printed). */
import fs from 'node:fs';
import path from 'node:path';
import assert from 'node:assert/strict';
import { createHash, randomBytes } from 'node:crypto';
import { web3 } from '../../log/lib/chain.mjs';
import { IdlCoder } from '../../log/lib/idl.mjs';
import { DrillKit, DRILL_PARAMS } from '../../log/lib/drillkit.mjs';
import { Batcher } from '../../log/lib/batcher.mjs';
import { SimNotary } from '../../log/lib/sim.mjs';
import { batchPath } from '../../log/lib/store.mjs';
import { assess, prove } from '../../log/lib/prove.mjs';
import * as sdk from '../../sdk/dist/index.js';

const { Keypair, PublicKey, SystemProgram, TransactionInstruction, LAMPORTS_PER_SOL } = web3;
const RPC = process.env.APOSTILLE_RPC || 'http://127.0.0.1:46899';
const run = process.env.APOSTILLE_DEVX_RUN || '/Users/artem/Desktop/sol/scratchpad/apostille-devx/run';
const ex = path.resolve(new URL('..', import.meta.url).pathname);
const t0 = Date.now();
const report = { rpc: RPC, steps: [] };
const step = (name, data = {}) => { report.steps.push({ name, ...data }); process.stdout.write(`[${((Date.now() - t0) / 1000).toFixed(1)}s] ${name} ${JSON.stringify(data, (k, v) => (typeof v === 'bigint' ? v.toString() : v))}\n`); };
const sha = (...p) => { const h = createHash('sha256'); for (const x of p) h.update(x); return h.digest(); };

const kit = new DrillKit({ rpc: RPC, run, idl: JSON.parse(fs.readFileSync(path.join(run, 'apostille.json'), 'utf8')), storeDir: path.join(run, 'data', 'log') });
fs.rmSync(path.join(run, 'data'), { recursive: true, force: true });
const ch = kit.chain;
const params = await kit.ensureConfig();
step('config', { epoch_batches: params.epoch_batches, batch_slots: params.batch_slots });
// a Grade B lab notary: its BatchLog (the verifier's DrillKit size first, then older sizes), a bond from a settled tab inside the
// program's reserve rule (a notary holds at most 500 calls' worth unspent on a tab, FZ-17), and a SimNotary that writes the log store
const fresh = async () => {
  const kp = Keypair.generate();
  const batchLog = await kit.addNotary(kp);
  await kit.bond(kp, 400);
  return { kp, batchLog, sim: new SimNotary({ store: kit.store, programId: kit.program.toBytes(), domain: await ch.domain(), key: kit.simKey(kp) }) };
};
let notary;
const base = kit.logSpace;
const sizes = [base];
for (const entry of [96, 88]) for (const centry of [120, 88, 80]) sizes.push(8 + 64 + 16 * entry + 8 * centry);
for (const space of [...new Set(sizes)]) {
  kit.logSpace = space;
  try { notary = await fresh(); break; } catch (e) { if (!String(e.code || e.message).includes('BadBatchLog')) throw e; }
}
if (!notary) throw new Error('no BatchLog size the program accepts');
step('notary', { key: notary.kp.publicKey.toBase58(), batch_log: notary.batchLog.toBase58() });

const load = (name) => {
  const idl = JSON.parse(fs.readFileSync(path.join(ex, 'target', 'idl', `${name}.json`), 'utf8'));
  return { idl, coder: new IdlCoder(idl), id: new PublicKey(idl.address) };
};
const T = load('treasury');
const R = load('resolver');
const ixOf = (P, name, args, accounts) => {
  const { data, keys } = P.coder.instruction(name, args, accounts);
  return new TransactionInstruction({ programId: P.id, data: Buffer.from(data), keys: keys.map((k) => ({ ...k, pubkey: new PublicKey(k.pubkey) })) });
};
const pda = (P, ...seeds) => PublicKey.findProgramAddressSync(seeds.map((s) => (typeof s === 'string' ? Buffer.from(s) : s instanceof PublicKey ? s.toBuffer() : Buffer.from(s))), P.id)[0];
const u64 = (n) => { const b = Buffer.alloc(8); b.writeBigUInt64LE(BigInt(n)); return b; };
const acct = async (P, name, addr) => P.coder.account(name.charAt(0).toUpperCase() + name.slice(1), (await ch.conn.getAccountInfo(addr, 'confirmed')).data);
const expectFail = async (f, code) => {
  try { await f(); } catch (e) { const m = `${e.message} ${(e.logs || []).join(' ')}`; if (!m.includes(code)) throw new Error(`expected ${code}, got ${m.slice(0, 400)}`); return code; }
  throw new Error(`expected ${code}`);
};

const operator = kit.key('operator');
const submitter = kit.key('submitter');
for (const k of [operator, submitter]) await kit.topUp(k);
const recipient = Keypair.generate().publicKey;
const MODEL = 'claude-haiku-4-5-20251001'; // the SimNotary's model for index 0
const modelHash = sha(Buffer.from(MODEL));
let seq = 0n;
let lastPost = 0n;

/** A batch whose receipts carry the given overrides; posted by the batcher; returns each receipt's bytes and proof. */
async function sealedBatch(overrides) {
  const s = seq++;
  const w = await notary.sim.writeBatch(s, overrides.length, { afterSlot: overrides[0].after_slot, mutate: (i, r) => ({ ...r, ...overrides[i] }) });
  // the verifier's batcher posts it (it retries while the program's rate rules say wait)
  await kit.postAll(new Batcher({ chain: ch, store: kit.store, notary: notary.kp.publicKey.toBase58(), payer: kit.K.ops }), 1);
  lastPost = await slotNow();
  return { s, w };
}

/** receipts of a posted batch, read back from the store exactly as a client would get them */
async function receiptsOf(w) {
  const leaves = w.leaves;
  const list = [];
  for (let i = 0; i < leaves.length; i++) list.push({ proof: (await sdk.inclusionPath(i, leaves)).map((x) => Array.from(x)) });
  return list;
}

const verifyAccounts = { apostille: ch.program, config: ch.configPda, notary: ch.notaryPda(notary.kp.publicKey), batch_log: notary.batchLog, epoch: null };
const respCommit = (salt, bytes) => sha(Buffer.from('APOSTILLE-RESP-1'), salt, bytes);
const slotNow = async () => BigInt(await ch.slot());

// ---------------- treasury
const tid = BigInt("0x" + randomBytes(6).toString("hex"));
const treasury = pda(T, 'treasury', operator.publicKey, u64(tid));
await ch.send([ixOf(T, 'init_treasury', { id: tid, model_hash: modelHash, min_grade: 0, min_witnesses: 0, max_spend: BigInt(LAMPORTS_PER_SOL) }, { operator: operator.publicKey, treasury, system_program: SystemProgram.programId })], [operator]);
await ch.send([ixOf(T, 'deposit', { lamports: 2n * BigInt(LAMPORTS_PER_SOL) }, { from: operator.publicKey, treasury, system_program: SystemProgram.programId })], [operator]);
const spend = 7n, lamports = 250_000_000n;
const proposal = pda(T, 'proposal', treasury, u64(spend));
const spendRequest = sha(Buffer.from(`canonical request: approve spend ${spend}?`)); // stands for request_commit of the published request
await ch.send([ixOf(T, 'propose', { spend_id: spend, recipient, lamports, request_commit: spendRequest }, { operator: operator.publicKey, treasury, proposal, system_program: SystemProgram.programId })], [operator]);
const filed = (await acct(T, 'proposal', proposal)).filed_slot;
step('treasury: proposed', { treasury: treasury.toBase58(), filed_slot: filed });
await kit.waitSlot(BigInt(filed) + 2n);

const salt = randomBytes(32);
const line = `APPROVE ${spend} ${recipient.toBase58()} ${lamports}`;
const good = Buffer.from(JSON.stringify({ body: { content: [{ text: `${line}.`, type: 'text' }], model: MODEL }, status: 200, v: 1 }));
const wrongAmount = Buffer.from(JSON.stringify({ body: { content: [{ text: `APPROVE ${spend} ${recipient.toBase58()} ${lamports}0`, type: 'text' }] }, status: 200, v: 1 }));
const now1 = await slotNow();
const A = await sealedBatch([
  { after_slot: now1 - 1n, request_commit: spendRequest, response_commit: respCommit(salt, good) },                                   // 0: the approval
  { after_slot: now1 - 1n, request_commit: spendRequest, response_commit: respCommit(salt, wrongAmount), model_reported: MODEL },    // 1: approves 10x the amount
  { after_slot: BigInt(filed) - 1n, request_commit: spendRequest, response_commit: respCommit(salt, good), model_reported: MODEL },  // 2: sealed before the proposal
  { after_slot: now1 - 1n, request_commit: spendRequest, response_commit: respCommit(salt, good), model_reported: 'gpt-5-mini-2025-08-07' }, // 3: another model
  { after_slot: now1 - 1n, request_commit: randomBytes(32), response_commit: respCommit(salt, good), model_reported: MODEL },        // 4: another request
]);
const proofsA = await receiptsOf(A.w);
const bytesOf = (w, i) => {
  const all = fs.readFileSync(kit.store.file(batchPath(notary.kp.publicKey.toBase58(), w.head.seq, 'receipts.bin')));
  let o = 0; const out = [];
  while (o < all.length) { const n = all.readUInt16LE(o); out.push(all.subarray(o + 2, o + 2 + n)); o += 2 + n; }
  return out[i];
};
step('batch A posted', { seq: A.s.toString(), size: 5 });

// ---- the SDK against the real program: return data of `verify` and `notary_status` (the stable interface), and verifyOnChain
const DOMAIN = Buffer.from(await ch.domain()).toString('hex');
// simulate one instruction and take its return data: an unsigned transaction built by the SDK (compileMessage), the RPC puts in a
// current blockhash itself (replaceRecentBlockhash), so no race with a blockhash the node has not seen at this commitment
const simulate = async (i) => {
  const message = sdk.compileMessage(kit.K.ops.publicKey.toBase58(), [i], sdk.encodeBase58(new Uint8Array(32)));
  const wire = sdk.concat(Uint8Array.of(1), new Uint8Array(64), message);
  const r = await sdk.httpRpc(RPC)('simulateTransaction', [sdk.toBase64(wire), { encoding: 'base64', sigVerify: false, replaceRecentBlockhash: true, commitment: 'confirmed' }]);
  if (r.value.err) throw Object.assign(new Error(`simulation failed: ${JSON.stringify(r.value.err)}`), { logs: r.value.logs });
  return sdk.returnDataOf(r, ch.program.toBase58());
};
const fileOf = (w, f) => fs.readFileSync(kit.store.file(batchPath(notary.kp.publicKey.toBase58(), w.head.seq, f)));
/** the bundle a client would hold for leaf i of a posted batch (apostille-bundle-1), from the log store files */
const bundleOf = async (w, i) => ({
  format: sdk.BUNDLE_FORMAT, program_id: ch.program.toBase58(), domain: DOMAIN,
  receipt: sdk.decodeReceipt(new Uint8Array(bytesOf(w, i))),
  promise_sig: fileOf(w, 'promises.bin').subarray(64 * i, 64 * i + 64).toString('hex'),
  issue_slot: fileOf(w, 'issue.bin').readBigUInt64LE(8 * i).toString(),
  batch: { seq: String(w.head.seq), size: w.head.size, root: Buffer.from(w.head.root).toString('hex'), first_after_slot: String(w.head.first_after_slot), last_after_slot: String(w.head.last_after_slot), head_sig: Buffer.from(w.head.head_sig).toString('hex') },
  proof: { index: i, size: w.leaves.length, path: (await sdk.inclusionPath(i, w.leaves)).map(sdk.toHex) },
});
const rpc = sdk.httpRpc(RPC);
{
  const pid = ch.program.toBase58();
  const vr = sdk.decodeVerifyResult(await simulate(await sdk.verifyIx({ notary: notary.kp.publicKey.toBase58(), batchLog: notary.batchLog.toBase58(), receipt: bytesOf(A.w, 0), proof: proofsA[0].proof.map((x) => Uint8Array.from(x)), programId: pid })));
  const rc = sdk.decodeReceipt(new Uint8Array(bytesOf(A.w, 0)));
  assert.equal(vr.version, 2);
  assert.equal(vr.leaf, sdk.toHex(await sdk.leafOf(new Uint8Array(bytesOf(A.w, 0)))));
  assert.deepEqual([vr.notary, vr.notary_status, vr.notary_faulted, vr.notary_fault_seq, vr.grade], [notary.kp.publicKey.toBase58(), 'active', false, null, 'B']);
  assert.deepEqual([vr.batch_seq, vr.leaf_index, vr.batch_size, vr.after_slot, vr.via_epoch], [A.s.toString(), 0, 5, rc.after_slot, false]);
  assert.deepEqual([vr.request_commit, vr.response_commit, vr.usage_in, vr.usage_out, vr.tab, vr.flags, vr.provider_id], [rc.request_commit, rc.response_commit, rc.usage_in, rc.usage_out, rc.tab, rc.flags, rc.provider_id]);
  assert.equal(vr.model_reported_hash, sdk.toHex(await sdk.modelHash(rc.model_reported)));
  const ns = sdk.decodeNotaryStatus(await simulate(await sdk.notaryStatusIx({ notary: notary.kp.publicKey.toBase58(), programId: pid })));
  assert.deepEqual([ns.version, ns.notary, ns.status, ns.faulted, ns.fault_seq, ns.grade, ns.index], [1, vr.notary, 'active', false, null, 'B', vr.notary_index]);
  assert.equal(ns.next_seq, (A.s + 1n).toString());
  const oc = await sdk.verifyOnChain(await bundleOf(A.w, 0), { rpc, programId: pid });
  assert.equal(oc.ok, true, JSON.stringify(oc.checks.filter((c) => !c.ok)));
  assert.deepEqual([oc.level, oc.grade, oc.chain.notary_status, oc.chain.notary_index, oc.chain.batch_on_chain, oc.chain.root_matches, oc.chain.posted_slot], ['included', 'B', 'active', ns.index, true, true, vr.before_slot]);
  step('sdk: verify + notary_status return data and verifyOnChain agree with the chain', { verify_result_version: vr.version, notary_index: ns.index, before_slot: vr.before_slot });
}

// ---- the SDK's tab builders and its own transaction sender on the real program: open → reserve (the notary's signed message,
//      any payer) → top up → a second, cumulative reserve → request close; a reserve signed by another key is refused
{
  const pid = ch.program.toBase58();
  const owner = kit.K.user;
  const asOwner = sdk.payerSender({ rpc, payerSecretKey: owner.secretKey });
  const asAnyone = sdk.payerSender({ rpc, payerSecretKey: kit.K.ops.secretKey });
  const id = BigInt('0x' + randomBytes(6).toString('hex'));
  const session = await sdk.newSessionKey();
  const { tab, ix: openIx } = await sdk.openTabIx({ owner: owner.publicKey.toBase58(), id, depositLamports: BigInt(LAMPORTS_PER_SOL), sessionKeyHash: await sdk.sessionKeyHash(session.publicKey), dailyCapLamports: BigInt(LAMPORTS_PER_SOL), minGrade: 'B', programId: pid });
  await asOwner([openIx]);
  let t = await sdk.readTab(rpc, tab, pid);
  assert.equal(t.session_key_hash && sdk.toHex(t.session_key_hash), await sdk.sessionKeyHash(session.publicKey));
  assert.deepEqual(sdk.tabReserves(t), { remaining: String(LAMPORTS_PER_SOL), held: '0', unreserved: String(LAMPORTS_PER_SOL), free_slots: 4, meters: [] });
  const nkey = notary.kp.publicKey.toBase58();
  const signed = async (reserved, signer = notary.kp.secretKey) => sdk.ed25519Sign(signer, sdk.reserveMessage(pid, DOMAIN, tab, t.opened_slot, reserved));
  // an offer exactly as the gateway's GET /reserve gives it, checked by the SDK and sent by a third party
  const offer = async (reserved) => ({ tab, notary: nkey, needed: true, held: '0', free: '0', generation: String(t.opened_slot), reserved: String(reserved), reserve_sig: sdk.toHex(await signed(reserved)) });
  const sig1 = await asAnyone(await sdk.reserveInstructions(await offer(2_000_000n), { programId: pid, domain: DOMAIN, expectTab: tab }));
  t = await sdk.readTab(rpc, tab, pid);
  const idx = (await sdk.readNotary(rpc, nkey, pid)).index;
  assert.deepEqual(sdk.tabReserves(t).meters, [{ notary_index: idx, reserved: '2000000', charged: '0', unspent: '2000000', paid_calls: '0', exempt_calls: '0' }]);
  // another key's signature over the same message: the program refuses the transaction
  const forged = await sdk.reserveIxs({ notary: nkey, tab, generation: t.opened_slot, reserved: 3_000_000n, signature: await signed(3_000_000n, kit.K.prover.secretKey), domain: DOMAIN, programId: pid });
  await assert.rejects(asAnyone(forged), /failed|custom program error|Simulation|precompile|0x/i);
  await asOwner([await sdk.topUpIx({ owner: owner.publicKey.toBase58(), id, lamports: 500_000_000n, programId: pid })]);
  await asAnyone(await sdk.reserveInstructions(await offer(5_000_000n), { programId: pid, domain: DOMAIN, expectTab: tab }));
  t = await sdk.readTab(rpc, tab, pid);
  const rsv = sdk.tabReserves(t);
  assert.deepEqual([rsv.remaining, rsv.held, rsv.unreserved, rsv.free_slots], ['1500000000', '5000000', '1495000000', 3]);
  await asOwner([await sdk.requestCloseIx({ owner: owner.publicKey.toBase58(), id, programId: pid })]);
  t = await sdk.readTab(rpc, tab, pid);
  assert.notEqual(BigInt(t.close_at), 0n);
  await assert.rejects(asAnyone(await sdk.reserveInstructions(await offer(6_000_000n), { programId: pid, domain: DOMAIN, expectTab: tab })), /failed|custom program error|0x/i);
  step('sdk: tab opened, reserved twice by a third-party payer, topped up, closing (payerSender on the real chain)', { tab, reserve_sig: sig1, held: rsv.held, unreserved: rsv.unreserved });
}

const stage = (bytes) => ch.send([ixOf(T, 'stage', { offset: 0, bytes }, { operator: operator.publicKey, treasury, proposal })], [operator]);
const execute = (i, to = recipient, signer = submitter) => ch.send([ixOf(T, 'execute', { salt, receipt: bytesOf(A.w, i), proof: proofsA[i].proof, epoch_proof: null }, { treasury, proposal, recipient: to, ...verifyAccounts })], [signer], { cu: 600_000 });

await stage(wrongAmount);
step('treasury: 10x amount refused', { error: await expectFail(() => execute(1), 'NotApproved') });
await stage(good);
step('treasury: decision sealed before the proposal refused', { error: await expectFail(() => execute(2), 'Stale') });
step('treasury: another model refused', { error: await expectFail(() => execute(3), 'Policy') });
step('treasury: an answer to another request refused', { error: await expectFail(() => execute(4), 'Request') });
step('treasury: wrong recipient refused', { error: await expectFail(() => execute(0, Keypair.generate().publicKey), 'Recipient') });
step('treasury: the staged response must match the commit', { error: await expectFail(() => execute(1), 'Commit') });
const before = BigInt(await ch.conn.getBalance(recipient, 'confirmed'));
const sig = await execute(0);
const after = BigInt(await ch.conn.getBalance(recipient, 'confirmed'));
assert.equal(after - before, lamports);
const p = await acct(T, 'proposal', proposal);
assert.equal(p.executed, true);
step('treasury: executed', { sig, paid: (after - before).toString(), leaf: Buffer.from(p.leaf).toString('hex').slice(0, 16) });
step('treasury: replay refused', { error: await expectFail(() => execute(0), 'Done') });

// ---------------- resolver
const qid = BigInt("0x" + randomBytes(6).toString("hex"));
const question = pda(R, 'question', operator.publicKey, u64(qid));
const reqCommit = sha(Buffer.from('fixed question: is 7919 prime?'));
const open = await slotNow();
const CHALLENGE = 12n;
await ch.send([ixOf(R, 'create_question', { id: qid, request_commit: reqCommit, model_hash: modelHash, min_grade: 0, min_witnesses: 0, open_slot: open, challenge_slots: CHALLENGE, marker_a: 'YES', marker_b: 'NO' }, { creator: operator.publicKey, question, system_program: SystemProgram.programId })], [operator]);
const reveal = pda(R, 'reveal', question, submitter.publicKey);
await ch.send([ixOf(R, 'open_reveal', {}, { submitter: submitter.publicKey, question, reveal, system_program: SystemProgram.programId })], [submitter]);
await kit.waitSlot(open + 4n);
const yes = Buffer.from(JSON.stringify({ body: { text: 'YES' }, status: 200, v: 1 }));
const no = Buffer.from(JSON.stringify({ body: { text: 'NO' }, status: 200, v: 1 }));
const both = Buffer.from(JSON.stringify({ body: { text: 'YES or NO' }, status: 200, v: 1 }));
const now2 = await slotNow();
const PUB = 2 | 4; // flags: salted + published (the text is in the Register): only such receipts count for the resolver (A2-22)
const B = await sealedBatch([
  { after_slot: now2 - 1n, request_commit: reqCommit, response_commit: respCommit(salt, yes), model_reported: MODEL, flags: PUB },  // 0: later YES
  { after_slot: now2 - 3n, request_commit: reqCommit, response_commit: respCommit(salt, no), model_reported: MODEL, flags: PUB },   // 1: earlier NO
  { after_slot: now2 - 2n, request_commit: randomBytes(32), response_commit: respCommit(salt, yes), model_reported: MODEL, flags: PUB }, // 2: another request
  { after_slot: now2 - 2n, request_commit: reqCommit, response_commit: respCommit(salt, both), model_reported: MODEL, flags: PUB }, // 3: neither answer clearly
  { after_slot: open - 1n, request_commit: reqCommit, response_commit: respCommit(salt, no), model_reported: MODEL, flags: PUB },    // 4: before open
]);
const proofsB = await receiptsOf(B.w);
step('batch B posted', { seq: B.s.toString(), size: 5 });
const finalize = (q, notaryKey = notary.kp.publicKey) => ch.send([ixOf(R, 'finalize', {}, { question: q, apostille: ch.program, notary: ch.notaryPda(notaryKey) })], [submitter], { cu: 300_000 });
const rstage = (bytes) => ch.send([ixOf(R, 'stage', { offset: 0, bytes }, { submitter: submitter.publicKey, reveal })], [submitter]);
const submit = (i) => ch.send([ixOf(R, 'submit', { salt, receipt: bytesOf(B.w, i), proof: proofsB[i].proof, epoch_proof: null }, { submitter: submitter.publicKey, question, reveal, ...verifyAccounts })], [submitter], { cu: 600_000 });

await rstage(yes);
await submit(0);
let q = await acct(R, 'question', question);
assert.equal(q.answer, 1);
step('resolver: YES recorded', { after_slot: q.after_slot });
step('resolver: another request refused', { error: await expectFail(() => submit(2), 'Request') });
await rstage(both);
await submit(3);
q = await acct(R, 'question', question);
assert.equal(q.answer, 3);
step('resolver: an earlier answer with both markers is recorded as unclear, it is still the earlier answer', { answer: q.answer });
await rstage(no);
step('resolver: an answer sealed before open refused', { error: await expectFail(() => submit(4), 'TooEarly') });
await submit(1);
q = await acct(R, 'question', question);
assert.equal(q.answer, 2);
step('resolver: an earlier NO replaced it', { after_slot: q.after_slot });
await rstage(yes);
step('resolver: a later answer cannot replace it', { error: await expectFail(() => submit(0), 'NotEarlier') });
step('resolver: finalize waits for the window', { error: await expectFail(() => finalize(question), 'StillOpen') });
const q1Window = BigInt(q.window_from_slot) + CHALLENGE + 1n;

// ---------------- resolver, audit2 A2-22: the caller asks several times and opens only the answer it likes
// On chain the earliest published answer is NO. The caller opens its later YES. A third party, with no text at all, shows the earlier
// receipt (contest): the YES is dropped and the question cannot be finalized until that earlier receipt is opened. Its text is in the
// Register, so the third party opens it too: NO. An even earlier call that was NOT published never counts, for nobody.
{
  const third = kit.K.prover; // somebody who made none of the calls
  const qid3 = BigInt("0x" + randomBytes(6).toString("hex"));
  const question3 = pda(R, 'question', operator.publicKey, u64(qid3));
  const req3 = sha(Buffer.from('fixed question 3: will it settle above 100?'));
  const open3 = await slotNow();
  await ch.send([ixOf(R, 'create_question', { id: qid3, request_commit: req3, model_hash: modelHash, min_grade: 0, min_witnesses: 0, open_slot: open3, challenge_slots: CHALLENGE, marker_a: 'YES', marker_b: 'NO' }, { creator: operator.publicKey, question: question3, system_program: SystemProgram.programId })], [operator]);
  const revealCaller = pda(R, 'reveal', question3, submitter.publicKey);
  const revealThird = pda(R, 'reveal', question3, third.publicKey);
  await ch.send([ixOf(R, 'open_reveal', {}, { submitter: submitter.publicKey, question: question3, reveal: revealCaller, system_program: SystemProgram.programId })], [submitter]);
  await ch.send([ixOf(R, 'open_reveal', {}, { submitter: third.publicKey, question: question3, reveal: revealThird, system_program: SystemProgram.programId })], [third]);
  await kit.waitSlot(open3 + 5n);
  const n3 = await slotNow();
  const D = await sealedBatch([
    { after_slot: n3 - 4n, request_commit: req3, response_commit: respCommit(salt, yes), model_reported: MODEL, flags: 2 },    // 0: the very first call, YES, NOT published
    { after_slot: n3 - 3n, request_commit: req3, response_commit: respCommit(salt, no), model_reported: MODEL, flags: PUB },   // 1: the earliest published answer: NO
    { after_slot: n3 - 1n, request_commit: req3, response_commit: respCommit(salt, yes), model_reported: MODEL, flags: PUB },  // 2: the caller's later YES
  ]);
  const proofsD = await receiptsOf(D.w);
  const submit3 = (i, who, reveal) => ch.send([ixOf(R, 'submit', { salt, receipt: bytesOf(D.w, i), proof: proofsD[i].proof, epoch_proof: null }, { submitter: who.publicKey, question: question3, reveal, ...verifyAccounts })], [who], { cu: 600_000 });
  const contest3 = (i, who) => ch.send([ixOf(R, 'contest', { receipt: bytesOf(D.w, i), proof: proofsD[i].proof, epoch_proof: null }, { contester: who.publicKey, question: question3, ...verifyAccounts })], [who], { cu: 600_000 });
  const stage3 = (who, reveal, bytes) => ch.send([ixOf(R, 'stage', { offset: 0, bytes }, { submitter: who.publicKey, reveal })], [who]);
  const read3 = () => acct(R, 'question', question3);
  const leafD = async (i) => Buffer.from(await sdk.leafOf(new Uint8Array(bytesOf(D.w, i)))).toString('hex');

  await stage3(submitter, revealCaller, yes);
  await submit3(2, submitter, revealCaller);
  let q3 = await read3();
  assert.deepEqual([q3.answer, q3.shown, Buffer.from(q3.leaf).toString('hex')], [1, true, await leafD(2)]);
  step('A2-22: the caller opened only its later YES', { after_slot: q3.after_slot });
  step('A2-22: an unpublished call does not count, even opened by its caller', { error: await expectFail(() => submit3(0, submitter, revealCaller), 'NotPublished') });
  step('A2-22: an unpublished call cannot be used to contest either', { error: await expectFail(() => contest3(0, third), 'NotPublished') });
  await contest3(1, third);
  q3 = await read3();
  assert.deepEqual([q3.answer, q3.shown, Buffer.from(q3.leaf).toString('hex')], [0, true, await leafD(1)]);
  step('A2-22: a third party showed the earlier receipt without its text: the YES is dropped', { after_slot: q3.after_slot, answer: q3.answer });
  step('A2-22: the caller cannot put its later YES back', { error: await expectFail(() => submit3(2, submitter, revealCaller), 'NotEarlier') });
  step('A2-22: a later receipt cannot contest an earlier one', { error: await expectFail(() => contest3(2, submitter), 'NotEarlier') });
  await kit.waitSlot(BigInt(q3.window_from_slot) + CHALLENGE + 1n);
  step('A2-22: no finalize while the earliest receipt is unopened, however long the window has passed', { error: await expectFail(() => finalize(question3), 'Unopened') });
  // the published text is public: the third party opens the earliest receipt itself
  await stage3(third, revealThird, yes);
  step('A2-22: the earliest receipt opens only with its own text', { error: await expectFail(() => submit3(1, third, revealThird), 'Commit') });
  await stage3(third, revealThird, no);
  await submit3(1, third, revealThird);
  q3 = await read3();
  assert.deepEqual([q3.answer, Buffer.from(q3.leaf).toString('hex')], [2, await leafD(1)]);
  step('A2-22: the third party opened the earliest published answer: NO', { answer: q3.answer });
  step('A2-22: opening restarts the window', { error: await expectFail(() => finalize(question3), 'StillOpen') });
  await kit.waitSlot(BigInt(q3.window_from_slot) + CHALLENGE + 1n);
  await finalize(question3);
  q3 = await read3();
  assert.deepEqual([q3.answer, q3.final_], [2, true]);
  step('A2-22: final answer is the earliest published one, NO (not the YES the caller chose)', { answer: 'NO', leaf: (await leafD(1)).slice(0, 16) });
  step('A2-22: nothing moves after final', { error: await expectFail(() => contest3(1, third), 'Closed') });
}

// ---------------- resolver, the A2-22 residual: the caller streams its published call, reads the first tokens and cuts the
// connection on an answer it dislikes. The gateway seals what was seen with the upstream_error flag (incomplete) and the model string
// already reported. That receipt counts: a third party contests with it, the caller's next sample (YES) is dropped, and the cut
// answer opens as "unclear" whatever its partial text says. A provider's own error (no model string) still fails the policy.
{
  const third = kit.K.prover;
  const qid4 = BigInt("0x" + randomBytes(6).toString("hex"));
  const question4 = pda(R, 'question', operator.publicKey, u64(qid4));
  const req4 = sha(Buffer.from('fixed question 4: did the upgrade pass?'));
  const open4 = await slotNow();
  await ch.send([ixOf(R, 'create_question', { id: qid4, request_commit: req4, model_hash: modelHash, min_grade: 0, min_witnesses: 0, open_slot: open4, challenge_slots: CHALLENGE, marker_a: 'YES', marker_b: 'NO' }, { creator: operator.publicKey, question: question4, system_program: SystemProgram.programId })], [operator]);
  const revealCaller = pda(R, 'reveal', question4, submitter.publicKey);
  const revealThird = pda(R, 'reveal', question4, third.publicKey);
  await ch.send([ixOf(R, 'open_reveal', {}, { submitter: submitter.publicKey, question: question4, reveal: revealCaller, system_program: SystemProgram.programId })], [submitter]);
  await ch.send([ixOf(R, 'open_reveal', {}, { submitter: third.publicKey, question: question4, reveal: revealThird, system_program: SystemProgram.programId })], [third]);
  await kit.waitSlot(open4 + 5n);
  const n4 = await slotNow();
  const CUT = 1 | 2 | 4 | 32; // streamed, salted, published, upstream_error: flags 39, what the gateway seals for a dropped stream
  const cutNo = Buffer.from(JSON.stringify({ body: { text: 'NO' }, incomplete: true, status: 200, v: 1 })); // the partial text even says NO
  const provErr = Buffer.from(JSON.stringify({ body: { error: { type: 'overloaded_error' } }, status: 529, v: 1 }));
  const E = await sealedBatch([
    { after_slot: n4 - 4n, request_commit: req4, response_commit: respCommit(salt, provErr), model_reported: '', flags: 2 | 4 | 32 }, // 0: the provider's own error: no model string
    { after_slot: n4 - 3n, request_commit: req4, response_commit: respCommit(salt, cutNo), model_reported: MODEL, flags: CUT },       // 1: the caller's first sample, cut on NO
    { after_slot: n4 - 1n, request_commit: req4, response_commit: respCommit(salt, yes), model_reported: MODEL, flags: PUB },        // 2: the caller's next sample: YES
  ]);
  const proofsE = await receiptsOf(E.w);
  const submit4 = (i, who, reveal) => ch.send([ixOf(R, 'submit', { salt, receipt: bytesOf(E.w, i), proof: proofsE[i].proof, epoch_proof: null }, { submitter: who.publicKey, question: question4, reveal, ...verifyAccounts })], [who], { cu: 600_000 });
  const contest4 = (i, who) => ch.send([ixOf(R, 'contest', { receipt: bytesOf(E.w, i), proof: proofsE[i].proof, epoch_proof: null }, { contester: who.publicKey, question: question4, ...verifyAccounts })], [who], { cu: 600_000 });
  const stage4 = (who, reveal, bytes) => ch.send([ixOf(R, 'stage', { offset: 0, bytes }, { submitter: who.publicKey, reveal })], [who]);
  const read4 = () => acct(R, 'question', question4);
  assert.equal(sdk.decodeReceipt(new Uint8Array(bytesOf(E.w, 1))).flags, 39);

  await stage4(submitter, revealCaller, yes);
  await submit4(2, submitter, revealCaller);
  let q4 = await read4();
  assert.equal(q4.answer, 1);
  step('A2-22 residual: the caller cut its first stream and opened its next sample, YES', { after_slot: q4.after_slot });
  step('A2-22 residual: a provider error (no model string) fails the model policy', { error: await expectFail(() => contest4(0, third), 'Policy') });
  await contest4(1, third);
  q4 = await read4();
  assert.deepEqual([q4.answer, q4.shown, Buffer.from(q4.leaf).toString('hex')], [0, true, Buffer.from(await sdk.leafOf(new Uint8Array(bytesOf(E.w, 1)))).toString('hex')]);
  step('A2-22 residual: a third party contested with the cut receipt (flags 39): the YES is dropped', { after_slot: q4.after_slot });
  step('A2-22 residual: the later YES cannot come back', { error: await expectFail(() => submit4(2, submitter, revealCaller), 'NotEarlier') });
  await kit.waitSlot(BigInt(q4.window_from_slot) + CHALLENGE + 1n);
  step('A2-22 residual: no finalize until the cut answer is opened', { error: await expectFail(() => finalize(question4), 'Unopened') });
  await stage4(third, revealThird, cutNo);
  await submit4(1, third, revealThird);
  q4 = await read4();
  assert.equal(q4.answer, 3);
  step('A2-22 residual: the cut answer opens as unclear, although its partial text says NO', { answer: q4.answer });
  await kit.waitSlot(BigInt(q4.window_from_slot) + CHALLENGE + 1n);
  await finalize(question4);
  q4 = await read4();
  assert.deepEqual([q4.answer, q4.final_], [3, true]);
  step('A2-22 residual: final answer is unclear: cutting the stream did not buy the caller its YES', { answer: 'unclear' });
}

// ---------------- resolver, a fault inside the challenge window (notary_status by CPI at finalize)
const other = await fresh(); // an unrelated notary, for the wrong-account check
const qid2 = BigInt("0x" + randomBytes(6).toString("hex"));
const question2 = pda(R, 'question', operator.publicKey, u64(qid2));
const open2 = await slotNow();
await ch.send([ixOf(R, 'create_question', { id: qid2, request_commit: reqCommit, model_hash: modelHash, min_grade: 0, min_witnesses: 0, open_slot: open2, challenge_slots: CHALLENGE, marker_a: 'YES', marker_b: 'NO' }, { creator: operator.publicKey, question: question2, system_program: SystemProgram.programId })], [operator]);
const reveal2 = pda(R, 'reveal', question2, submitter.publicKey);
await ch.send([ixOf(R, 'open_reveal', {}, { submitter: submitter.publicKey, question: question2, reveal: reveal2, system_program: SystemProgram.programId })], [submitter]);
await kit.waitSlot(open2 + 3n);
const now3 = await slotNow();
const C = await sealedBatch([{ after_slot: now3 - 1n, request_commit: reqCommit, response_commit: respCommit(salt, yes), model_reported: MODEL, flags: PUB }]);
const proofsC = await receiptsOf(C.w);
await ch.send([ixOf(R, 'stage', { offset: 0, bytes: yes }, { submitter: submitter.publicKey, reveal: reveal2 })], [submitter]);
const submit2 = () => ch.send([ixOf(R, 'submit', { salt, receipt: bytesOf(C.w, 0), proof: proofsC[0].proof, epoch_proof: null }, { submitter: submitter.publicKey, question: question2, reveal: reveal2, ...verifyAccounts })], [submitter], { cu: 600_000 });
await submit2();
let q2 = await acct(R, 'question', question2);
assert.equal(q2.answer, 1);
step('resolver 2: YES recorded from batch C', { seq: C.s.toString() });

// the notary promised another leaf at (C, 0) than the one it posted: anyone proves the omission, the notary is faulted from seq C on
const pr = C.w.promised[0];
const promise = { receipt: pr.bytes, issueSlot: pr.issueSlot, sig: pr.sig };
const assessed = await assess({ chain: ch, store: kit.store, promise });
assert.equal(assessed.kind, 'omission', assessed.detail);
const faultSig = await prove({ chain: ch, promise, a: assessed, prover: kit.K.prover });
const nsAfter = sdk.decodeNotaryStatus(await simulate(await sdk.notaryStatusIx({ notary: notary.kp.publicKey.toBase58(), programId: ch.program.toBase58() })));
assert.deepEqual([nsAfter.status, nsAfter.faulted, nsAfter.fault_seq, nsAfter.fault_kind], ['faulted', true, C.s.toString(), 'omission']);
step('fault proven on batch C (prove_omission)', { sig: faultSig, fault_seq: nsAfter.fault_seq });
{
  const pid = ch.program.toBase58();
  const voided = await sdk.verifyOnChain(await bundleOf(C.w, 0), { rpc, programId: pid });
  assert.equal(voided.ok, false);
  assert.equal(voided.chain.faulted_for_this_batch, true);
  const stands = await sdk.verifyOnChain(await bundleOf(B.w, 1), { rpc, programId: pid });
  assert.equal(stands.ok, true, JSON.stringify(stands.checks.filter((c) => !c.ok)));
  assert.deepEqual([stands.chain.notary_status, stands.chain.faulted_for_this_batch], ['faulted', false]);
  const vr = sdk.decodeVerifyResult(await simulate(await sdk.verifyIx({ notary: notary.kp.publicKey.toBase58(), batchLog: notary.batchLog.toBase58(), receipt: bytesOf(B.w, 1), proof: proofsB[1].proof.map((x) => Uint8Array.from(x)), programId: pid })));
  assert.deepEqual([vr.notary_status, vr.notary_faulted, vr.notary_fault_seq], ['faulted', true, C.s.toString()]);
  step('sdk: batch C void, batch B stands (verifyOnChain + VerifyResult.notary_fault_seq)', { fault_seq: vr.notary_fault_seq, batch_b: B.s.toString() });
}

await kit.waitSlot(BigInt(q2.window_from_slot) + CHALLENGE + 1n);
step('resolver 2: finalize refuses another notary account', { error: await expectFail(() => finalize(question2, other.kp.publicKey), 'WrongNotary') });
await finalize(question2);
q2 = await acct(R, 'question', question2);
assert.deepEqual([q2.answer, q2.final_, q2.shown, BigInt(q2.window_from_slot)], [0, false, false, 0n]);
step('resolver 2: the faulted answer is voided at finalize and the question reopens', { answer: q2.answer, final: q2.final_ });
step('resolver 2: the void receipt cannot be submitted again', { error: await expectFail(() => submit2(), 'FaultedBatch') });

// question 1 was answered from batch B, before the fault seq: it stands
await kit.waitSlot(q1Window);
await finalize(question);
q = await acct(R, 'question', question);
assert.equal(q.final_, true);
assert.equal(q.answer, 2);
step('resolver: final (its batch is before the fault seq)', { answer: 'NO', leaf: Buffer.from(q.leaf).toString('hex').slice(0, 16) });
step('resolver: closed after final', { error: await expectFail(() => submit(1), 'Closed') });
step('resolver: final is final', { error: await expectFail(() => finalize(question), 'Closed') });

report.ok = true;
fs.writeFileSync(path.join(run, 'examples-report.json'), JSON.stringify(report, (k, v) => (typeof v === 'bigint' ? v.toString() : v), 1));
console.log(JSON.stringify({ ok: true, steps: report.steps.length }));
