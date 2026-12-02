#!/usr/bin/env node
/* The CPI examples on a local chain (examples/test/chain.sh start first). A Grade B lab notary (the verifier part's DrillKit and
   SimNotary write the log store exactly as the gateway does; the batcher posts the signed head) issues receipts whose
   response_commit covers a staged response; then:
     treasury  init → deposit → propose → a sealed APPROVE answer → execute pays the recipient once; wrong amount, a stale decision,
               another model, a replay and the wrong recipient all fail
     resolver  a fixed question → a later YES is recorded → an answer to another request is refused → an earlier NO replaces it →
               a later one cannot → finalize only after the challenge window → final answer NO
   Prints a JSON report; exit 1 on any failed expectation. Keys live in the run dir (public keys only are printed). */
import fs from 'node:fs';
import path from 'node:path';
import assert from 'node:assert/strict';
import { createHash, randomBytes } from 'node:crypto';
import { web3 } from '../../log/lib/chain.mjs';
import { IdlCoder } from '../../log/lib/idl.mjs';
import { DrillKit, DRILL_PARAMS } from '../../log/lib/drillkit.mjs';
import { Batcher } from '../../log/lib/batcher.mjs';
import { batchPath } from '../../log/lib/store.mjs';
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
// the quick BatchLog size: the verifier's DrillKit value first (kept in step with program state.rs), then older cosign-entry sizes
let notary;
const base = kit.logSpace;
const sizes = [base];
for (const entry of [96, 88]) for (const centry of [120, 88, 80]) sizes.push(8 + 64 + 16 * entry + 8 * centry);
for (const space of [...new Set(sizes)]) {
  kit.logSpace = space;
  try { notary = await kit.freshNotary(); break; } catch (e) { if (!String(e.code || e.message).includes('BadBatchLog')) throw e; }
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
  // post_batch spacing (audit AP-26): a batch that is not full waits batch_slots after the previous one
  if (lastPost) await kit.waitSlot(lastPost + BigInt(params.batch_slots) + 1n);
  const w = await notary.sim.writeBatch(s, overrides.length, { afterSlot: overrides[0].after_slot, mutate: (i, r) => ({ ...r, ...overrides[i] }) });
  await new Batcher({ chain: ch, store: kit.store, notary: notary.kp.publicKey.toBase58(), payer: kit.K.ops }).step();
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
const B = await sealedBatch([
  { after_slot: now2 - 1n, request_commit: reqCommit, response_commit: respCommit(salt, yes), model_reported: MODEL },  // 0: later YES
  { after_slot: now2 - 3n, request_commit: reqCommit, response_commit: respCommit(salt, no), model_reported: MODEL },   // 1: earlier NO
  { after_slot: now2 - 2n, request_commit: randomBytes(32), response_commit: respCommit(salt, yes), model_reported: MODEL }, // 2: another request
  { after_slot: now2 - 2n, request_commit: reqCommit, response_commit: respCommit(salt, both), model_reported: MODEL }, // 3: ambiguous
  { after_slot: open - 1n, request_commit: reqCommit, response_commit: respCommit(salt, no), model_reported: MODEL },    // 4: before open
]);
const proofsB = await receiptsOf(B.w);
step('batch B posted', { seq: B.s.toString(), size: 5 });
const rstage = (bytes) => ch.send([ixOf(R, 'stage', { offset: 0, bytes }, { submitter: submitter.publicKey, reveal })], [submitter]);
const submit = (i) => ch.send([ixOf(R, 'submit', { salt, receipt: bytesOf(B.w, i), proof: proofsB[i].proof, epoch_proof: null }, { submitter: submitter.publicKey, question, reveal, ...verifyAccounts })], [submitter], { cu: 600_000 });

await rstage(yes);
await submit(0);
let q = await acct(R, 'question', question);
assert.equal(q.answer, 1);
step('resolver: YES recorded', { after_slot: q.after_slot });
step('resolver: another request refused', { error: await expectFail(() => submit(2), 'Request') });
await rstage(both);
step('resolver: ambiguous answer refused', { error: await expectFail(() => submit(3), 'Ambiguous') });
await rstage(no);
step('resolver: an answer sealed before open refused', { error: await expectFail(() => submit(4), 'TooEarly') });
await submit(1);
q = await acct(R, 'question', question);
assert.equal(q.answer, 2);
step('resolver: an earlier NO replaced it', { after_slot: q.after_slot });
await rstage(yes);
step('resolver: a later answer cannot replace it', { error: await expectFail(() => submit(0), 'NotEarlier') });
step('resolver: finalize waits for the window', { error: await expectFail(() => ch.send([ixOf(R, 'finalize', {}, { question })], [submitter]), 'StillOpen') });
await kit.waitSlot(BigInt(q.first_submit_slot) + CHALLENGE + 1n);
await ch.send([ixOf(R, 'finalize', {}, { question })], [submitter]);
q = await acct(R, 'question', question);
assert.equal(q.final_, true);
assert.equal(q.answer, 2);
step('resolver: final', { answer: 'NO', leaf: Buffer.from(q.leaf).toString('hex').slice(0, 16) });
step('resolver: closed after final', { error: await expectFail(() => submit(1), 'Closed') });

report.ok = true;
fs.writeFileSync(path.join(run, 'examples-report.json'), JSON.stringify(report, (k, v) => (typeof v === 'bigint' ? v.toString() : v), 1));
console.log(JSON.stringify({ ok: true, steps: report.steps.length }));
