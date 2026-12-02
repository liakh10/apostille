#!/usr/bin/env node
/* The verifier part's end-to-end run and fault drills on the local chain (log/test/e2e/chain.sh start first).
   1. config + quick params; three Grade B lab notaries (H honest-then-omission, Q equivocation, L late), each bonded by a settled tab
   2. H: batches written to the log store exactly as the gateway writes them → the batcher posts them (signed heads) → two witnesses
      fetch, check and cosign (sample proofs) → the crank folds the epochs → the indexer state, the /log proofs, `verify` one hop,
      and the consumer example's CPI `verify`
   3. drills, each paying its prover from the Fidelity Fund on chain:
      omission (H posts a batch with another leaf at a promised index; the caller proves it), equivocation (Q posts a root that its
      published signed head contradicts; a witness proves it), late (L never posts a promised batch; the caller proves it)
   Prints a JSON report and writes it to <run>/drill-report.json. Exit 1 on any failed expectation. Keys are made in the run dir,
   never printed (public keys only). */
import fs from 'node:fs';
import path from 'node:path';
import assert from 'node:assert/strict';
import { createHash, randomBytes } from 'node:crypto';
import { Chain, loadIdl, web3, keypairFromFile } from '../../lib/chain.mjs';
import { IdlCoder } from '../../lib/idl.mjs';
import { DirStore, batchPath } from '../../lib/store.mjs';
import { SimNotary } from '../../lib/sim.mjs';
import { Batcher, EpochCrank } from '../../lib/batcher.mjs';
import { LogService } from '../../lib/server.mjs';
import { assess, prove } from '../../lib/prove.mjs';
import { readBatch, splitReceipts } from '../../lib/batch.mjs';
import { headMsg, leafOf, batchLeaf } from '../../lib/receipt.mjs';
import { verifyInclusion, root as mroot } from '../../lib/merkle.mjs';
import { signer, concat, u64le, fromHex, hex, enc } from '../../lib/bytes.mjs';
import { Indexer } from '../../../indexer/lib/indexer.mjs';
import { Witness } from '../../../witness/lib/witness.mjs';

const { Keypair, PublicKey, SystemProgram, Transaction, LAMPORTS_PER_SOL } = web3;
const run = process.env.APOSTILLE_VERIFIER_RUN || '/Users/artem/Desktop/sol/scratchpad/apostille-verifier/run';
const repo = path.resolve(new URL('../../..', import.meta.url).pathname);
const RPC = process.env.APOSTILLE_RPC || 'http://127.0.0.1:44899';
const t0 = Date.now();
const say = m => process.stdout.write(`[${((Date.now() - t0) / 1000).toFixed(1)}s] ${m}\n`);
const sleep = ms => new Promise(r => setTimeout(r, ms));
const report = { rpc: RPC, steps: [] };
const step = (name, data = {}) => { report.steps.push({ name, ...data }); say(`${name} ${JSON.stringify(data, (k, v) => (typeof v === 'bigint' ? v.toString() : v))}`); };

const idl = loadIdl(path.join(run, 'apostille.json'));
const chain = new Chain({ rpc: RPC, idl });
const conn = chain.conn;
const program = chain.program;
const consumerIdl = loadIdl(path.join(repo, 'program/idl/consumer.json'));
const consumer = new PublicKey(consumerIdl.address);
const consumerCoder = new IdlCoder(consumerIdl);

// fresh state per run
const data = path.join(run, 'data');
fs.rmSync(data, { recursive: true, force: true });
fs.mkdirSync(data, { recursive: true });
const store = new DirStore(path.join(data, 'log'));
const keyFile = name => {
  const f = path.join(run, 'keys', `${name}.json`);
  if (!fs.existsSync(f)) { fs.mkdirSync(path.dirname(f), { recursive: true, mode: 0o700 }); fs.writeFileSync(f, JSON.stringify([...Keypair.generate().secretKey]), { mode: 0o600 }); }
  return keypairFromFile(f);
};
const admin = keypairFromFile(path.join(run, 'authority.json'));
const K = Object.fromEntries(['ops', 'user', 'prover', 'crank', 'w1', 'w2', 'w1owner', 'H', 'Q', 'L'].map(n => [n, keyFile(n)]));
const simKey = kp => signer(kp.secretKey);

async function airdrop(pub, sol) {
  const sig = await conn.requestAirdrop(pub, sol * LAMPORTS_PER_SOL);
  await conn.confirmTransaction(sig, 'confirmed');
}
async function waitSlot(target) { for (;;) { const s = BigInt(await chain.slot()); if (s >= BigInt(target)) return s; await sleep(150); } }
const balance = pub => conn.getBalance(pub, 'confirmed');
const expectFail = async (f, code) => { try { await f(); } catch (e) { const m = `${e.code || ''} ${e.message} ${(e.logs || []).join(' ')}`; if (code && !m.includes(code)) throw new Error(`expected ${code}, got ${m.slice(0, 300)}`); return m; } throw new Error(`expected a failure${code ? ` (${code})` : ''}`); };

async function setup() {
  for (const k of [admin, K.ops, K.user, K.prover, K.crank, K.w1, K.w2]) await airdrop(k.publicKey, 50);
  const programData = PublicKey.findProgramAddressSync([program.toBuffer()], new PublicKey('BPFLoaderUpgradeab1e11111111111111111111111'))[0];
  await chain.send([chain.ix('init_config', {}, { admin: admin.publicKey, config: chain.configPda, witness_pool: chain.poolPda(1), fidelity: chain.poolPda(2), treasury: chain.poolPda(3), program_data: programData, system_program: SystemProgram.programId })], [admin]);
  const cfg = await chain.config();
  const p = { ...cfg.params, max_merge_slots: 40n, cosign_window: 40n, epoch_batches: 2, notary_delay: 2n, measurement_delay: 2n, batch_slots: 8n, close_delay: 10n };
  await chain.send([chain.ix('set_params', { params: p }, { admin: admin.publicKey, config: chain.configPda })], [admin]);
  step('config', { program: program.toBase58(), admin: admin.publicKey.toBase58(), witness_bond: String(p.witness_bond), fee_per_call: String(p.fee_per_call) });
  return p;
}

const LOG_SPACE = 8 + 64 + 16 * 88 + 8 * 80; // quick build: 16-batch ring, 8-entry cosign ring
async function addNotary(kp) {
  const log = Keypair.generate();
  const rent = await conn.getMinimumBalanceForRentExemption(LOG_SPACE);
  await chain.send([
    SystemProgram.createAccount({ fromPubkey: admin.publicKey, newAccountPubkey: log.publicKey, lamports: rent, space: LOG_SPACE, programId: program }),
    chain.ix('propose_notary', { key: kp.publicKey, grade: 0, measurement: new Uint8Array(32), quote_hash: new Uint8Array(32), ops_payer: K.ops.publicKey },
      { admin: admin.publicKey, config: chain.configPda, notary: chain.notaryPda(kp.publicKey), batch_log: log.publicKey, measurement: null, system_program: SystemProgram.programId }),
  ], [admin, log]);
  const n = await chain.notary(kp.publicKey);
  await waitSlot(BigInt(n.activate_after_slot));
  await chain.send([chain.ix('activate_notary', {}, { config: chain.configPda, notary: chain.notaryPda(kp.publicKey), measurement: null })], [admin]);
  return log.publicKey;
}

/** a tab the user opens and the notary settles (signed settle message through the Ed25519 precompile): the notary's bond fills */
async function bond(kp, id, calls) {
  const tab = chain.tabPda(K.user.publicKey, id);
  await chain.send([chain.ix('open_tab', { id: BigInt(id), deposit: BigInt(LAMPORTS_PER_SOL), session_key_hash: new Uint8Array(32), daily_cap: BigInt(LAMPORTS_PER_SOL), min_grade: 0 },
    { owner: K.user.publicKey, config: chain.configPda, tab, system_program: SystemProgram.programId })], [K.user]);
  const t = await chain.decoded('Tab', tab);
  const meter = randomBytes(32);
  const msg = concat(enc.encode('APOSTILLE-SETTLE-1'), program.toBytes(), tab.toBytes(), u64le(t.opened_slot), u64le(calls), u64le(0), u64le(calls * 100), u64le(calls * 40), meter);
  const sig = simKey(kp).sign(msg);
  await chain.send([Chain.ed25519(kp.publicKey.toBytes(), msg, sig), chain.ix('settle', { paid_calls: BigInt(calls), exempt_calls: 0n, tokens_in: BigInt(calls * 100), tokens_out: BigInt(calls * 40), meter_root: meter },
    { config: chain.configPda, notary: chain.notaryPda(kp.publicKey), tab, witness_pool: chain.poolPda(1), fidelity: chain.poolPda(2), treasury: chain.poolPda(3), instructions: new PublicKey('Sysvar1nstructions1111111111111111111111111') })], [K.ops]);
  const n = await chain.notary(kp.publicKey);
  return { bond: n.bond, ops_earned: n.ops_earned };
}

async function simulateReturn(ixs, payer) {
  const { blockhash } = await conn.getLatestBlockhash('confirmed');
  const tx = new Transaction({ feePayer: payer.publicKey, recentBlockhash: blockhash }).add(...ixs);
  tx.sign(payer);
  const r = await conn.simulateTransaction(tx);
  return r.value;
}
function verifyAccounts(notaryKey, batchLog, epoch = null) { return { config: chain.configPda, notary: chain.notaryPda(notaryKey), batch_log: batchLog, epoch }; }

async function main() {
  const params = await setup();
  const logs = {};
  for (const n of ['H', 'Q', 'L']) logs[n] = await addNotary(K[n]);
  step('notaries active', Object.fromEntries(Object.entries(logs).map(([k]) => [k, K[k].publicKey.toBase58()])));
  for (const [i, n] of ['H', 'Q', 'L'].entries()) {
    const b = await bond(K[n], i + 1, 1000);
    assert.ok(BigInt(b.bond) > 0n, 'the settle filled the bond');
  }
  const fid0 = await balance(chain.poolPda(2));
  step('bonded by settled tabs', { fidelity_lamports: fid0 });

  // ---- the honest flow ----
  const H = new SimNotary({ store, programId: program.toBytes(), key: simKey(K.H) });
  let slot = BigInt(await chain.slot());
  const written = [];
  for (let s = 0n; s < 4n; s++) written.push(await H.writeBatch(s, [5, 9, 16, 3][Number(s)], { afterSlot: slot - 3n }));
  const batcher = new Batcher({ chain, store, notary: K.H.publicKey.toBase58(), payer: K.ops, statusFile: path.join(data, 'batcher-H.json') });
  const posted = await batcher.step();
  assert.equal(posted.length, 4);
  step('batcher posted', { seqs: posted.map(p => p.seq), signed_head: chain.postBatchByHead });
  // a tampered head never posts
  await expectFail(() => chain.send(chain.postBatchIxs({ payer: K.ops.publicKey, notary: K.H.publicKey.toBase58(), head: { ...written[0].head, seq: 4n }, headMessage: headMsg(program.toBytes(), K.H.publicKey.toBytes(), { ...written[0].head, seq: 4n }), batchLog: logs.H }), [K.ops]));

  const mkWitness = (kp, owner, name) => new Witness({ chain, store, key: kp, owner: owner?.publicKey?.toBase58(), indexer: new Indexer({ chain, stateFile: path.join(data, `${name}-events.json`) }), stateFile: path.join(data, `${name}.json`) });
  const W1 = mkWitness(K.w1, K.w1owner, 'w1'), W2 = mkWitness(K.w2, null, 'w2');
  const r1 = await W1.step(), r2 = await W2.step();
  assert.equal(r1.cosigned.length, 4); assert.equal(r2.cosigned.length, 4);
  step('two witnesses cosigned', { w1: r1.cosigned.map(c => `${c.seq}:${c.sample}`), w2: r2.cosigned.map(c => `${c.seq}:${c.sample}`) });
  const again = await W1.step();
  assert.equal(again.cosigned.length, 0, 'no double cosign');

  // epochs fold once the cosign windows are over
  const ring = await chain.batchLog(logs.H);
  await waitSlot(ring.entry(3n).posted_slot + BigInt(params.cosign_window) + 1n);
  const crank = new EpochCrank({ chain, payer: K.crank });
  const folded = await crank.step(K.H.publicKey.toBase58());
  assert.deepEqual(folded.map(f => f.n), ['0', '1']);
  step('epochs folded', { epochs: folded.map(f => f.n) });

  const indexer = new Indexer({ chain, stateFile: path.join(data, 'indexer-state.json') });
  await indexer.poll();
  const st = indexer.state;
  const ringNow = await chain.batchLog(logs.H);
  for (let s = 0; s < 4; s++) {
    const b = st.batches[`${K.H.publicKey.toBase58()}/${s}`];
    assert.equal(b.cosigns.length, 2);
    assert.equal(b.signers_hash, hex(ringNow.entry(BigInt(s)).signers_hash), 'the indexer follows the on-chain cosigner chain');
  }
  assert.equal(Object.keys(st.epochs).length, 2);
  step('indexer', { batches: Object.keys(st.batches).length, epochs: Object.keys(st.epochs).length, calls_paid: st.config.calls_paid, fidelity: st.pools.fidelity, witnesses: st.witnesses.length });

  // proofs from the log service, checked offline, then on chain (verify one hop), and the epoch path against the Epoch account
  const svc = new LogService({ store, programId: program.toBytes(), indexerFile: indexer.stateFile });
  const leafHex = hex(written[2].leaves[11]);
  const pr = await svc.proof(leafHex);
  assert.ok(pr.proof && pr.epoch, 'batch and epoch paths');
  const epAcc = await chain.epoch(K.H.publicKey, 1n);
  assert.equal(hex(epAcc.root), pr.epoch.root);
  assert.ok(verifyInclusion(batchLeaf(2n, pr.epoch.batch_size, written[2].head.root, BigInt(pr.epoch.posted_slot), pr.epoch.cosigns, fromHex(pr.epoch.signers_hash)), pr.epoch.index, pr.epoch.size, pr.epoch.path.map(x => fromHex(x)), epAcc.root));
  const receipt = fromHex(pr.receipt_hex);
  const vix = chain.ix('verify', { receipt, proof: pr.proof.path.map(x => fromHex(x)), epoch_proof: null }, verifyAccounts(K.H.publicKey, logs.H));
  const sim = await simulateReturn([vix], K.prover);
  assert.equal(sim.err, null, `verify: ${JSON.stringify(sim.logs?.slice(-4))}`);
  const ret = sim.returnData ? Buffer.from(sim.returnData.data[0], 'base64') : null;
  const vr = chain.coder.decode({ defined: { name: 'VerifyResult' } }, new Uint8Array(ret), 0)[0];
  assert.equal(hex(vr.leaf), leafHex); assert.equal(vr.witnesses, 2); assert.equal(vr.witnessed, false, 'quorum is 3 at launch params; two witnesses here');
  // via the epoch hop as well
  const eix = chain.ix('verify', { receipt, proof: pr.proof.path.map(x => fromHex(x)), epoch_proof: { batch_size: pr.epoch.batch_size, posted_slot: BigInt(pr.epoch.posted_slot), cosigns: pr.epoch.cosigns, signers_hash: fromHex(pr.epoch.signers_hash), path: pr.epoch.path.map(x => fromHex(x)) } }, verifyAccounts(K.H.publicKey, logs.H, chain.epochPda(K.H.publicKey, 1n)));
  const esim = await simulateReturn([eix], K.prover);
  assert.equal(esim.err, null, `verify via epoch: ${JSON.stringify(esim.logs?.slice(-4))}`);
  const bad = pr.proof.path.map(x => fromHex(x)); bad[0] = randomBytes(32);
  const bsim = await simulateReturn([chain.ix('verify', { receipt, proof: bad, epoch_proof: null }, verifyAccounts(K.H.publicKey, logs.H))], K.prover);
  assert.notEqual(bsim.err, null, 'a bad path fails');
  // the consumer example calls verify by CPI (the indexer counts it as a program that verified)
  const cdata = consumerCoder.instruction('check', { receipt, proof: pr.proof.path.map(x => fromHex(x)), epoch_proof: null }, { apostille: program, ...verifyAccounts(K.H.publicKey, logs.H) });
  const csig = await chain.send([new web3.TransactionInstruction({ programId: consumer, data: Buffer.from(cdata.data), keys: cdata.keys.map(k => ({ ...k, pubkey: new PublicKey(k.pubkey) })) })], [K.prover]);
  await indexer.poll();
  assert.equal(indexer.state.programs[consumer.toBase58()]?.calls, 1);
  step('proofs', { log_proof: 'ok', verify_one_hop: { witnesses: vr.witnesses, grade: vr.grade, before_slot: String(vr.before_slot) }, verify_epoch_hop: 'ok', bad_path: 'refused', consumer_cpi: csig });

  // ---- drill 1: omission. H promises leaf L at (4, 2), posts a batch holding another leaf there ----
  slot = BigInt(await chain.slot());
  const w4 = await H.writeBatch(4n, 6, { afterSlot: slot - 2n, mutate: (i, r) => (i === 2 ? { ...r, usage_out: r.usage_out + 1 } : null) });
  const p4 = await batcher.step();
  assert.equal(p4.length, 1, 'the batch is internally consistent: the batcher and the witnesses cannot see the omission');
  const promised = w4.promised[2];
  const promise = { receipt: promised.bytes, issueSlot: promised.issueSlot, sig: promised.sig };
  const a = await assess({ chain, store, promise });
  assert.equal(a.kind, 'omission', a.detail);
  const fidBefore = await balance(chain.poolPda(2)), proverBefore = await balance(K.prover.publicKey);
  const osig = await prove({ chain, promise, a, prover: K.prover });
  const proverGain = (await balance(K.prover.publicKey)) - proverBefore;
  const nH = await chain.notary(K.H.publicKey);
  assert.equal(nH.status, 3); assert.equal(BigInt(nH.fault_seq), 4n);
  assert.ok(proverGain > 0, `the prover was paid (net of fee): ${proverGain}`);
  // the substituted leaf at seq 4 no longer verifies; seq 2 (before the fault) still does
  const sub = splitReceipts((await readBatch(store, K.H.publicKey.toBase58(), 4n)).receiptsRaw)[2];
  const t4 = (await svc.batch(K.H.publicKey.toBase58(), 4n));
  const s4 = await simulateReturn([chain.ix('verify', { receipt: sub, proof: (await import('../../lib/merkle.mjs')).inclusionPath(t4.leaves, 2), epoch_proof: null }, verifyAccounts(K.H.publicKey, logs.H))], K.prover);
  assert.notEqual(s4.err, null, 'verify refuses the faulted seq');
  assert.equal((await simulateReturn([vix], K.prover)).err, null, 'earlier receipts keep verifying');
  await expectFail(() => prove({ chain, promise, a, prover: K.prover }));
  step('drill omission', { sig: osig, prover_net_gain_lamports: proverGain, fault_seq: String(nH.fault_seq), forged_leaf_verify: 'refused', earlier_receipts: 'verify', second_proof: 'refused' });

  // ---- drill 2: equivocation. Q publishes a signed head for seq 0 and posts another root for the same seq ----
  const Q = new SimNotary({ store, programId: program.toBytes(), key: simKey(K.Q) });
  slot = BigInt(await chain.slot());
  const wq = await Q.writeBatch(0n, 4, { afterSlot: slot - 2n });
  const other = Q.signHead({ ...wq.head, root: randomBytes(32) });
  await chain.send(chain.postBatchIxs({ payer: K.ops.publicKey, notary: K.Q.publicKey.toBase58(), head: other, headMessage: headMsg(program.toBytes(), K.Q.publicKey.toBytes(), other), batchLog: logs.Q }), [K.ops]);
  const ownerBefore = await balance(K.w1owner.publicKey);
  const rq = await W1.step();
  assert.equal(rq.proven.length, 1, `witness proved: ${JSON.stringify(rq)}`);
  const ownerGain = (await balance(K.w1owner.publicKey)) - ownerBefore;
  assert.ok(ownerGain > 0);
  assert.equal((await chain.notary(K.Q.publicKey)).status, 3);
  const rq2 = await W2.step();
  assert.equal(rq2.cosigned.length, 0, 'nobody cosigns the contradicted batch');
  step('drill equivocation', { sig: rq.proven[0].sig, witness_owner_gain_lamports: ownerGain, w1_findings: W1.state.findings.map(f => f.code) });

  // ---- drill 3: late. L issues promises for seq 0 and never posts the batch ----
  const L = new SimNotary({ store, programId: program.toBytes(), key: simKey(K.L) });
  slot = BigInt(await chain.slot());
  const wl = await L.writeBatch(0n, 3, { afterSlot: slot - 1n, writeHead: false });
  const lp = wl.promised[1];
  const lpromise = { receipt: lp.bytes, issueSlot: lp.issueSlot, sig: lp.sig };
  assert.equal((await assess({ chain, store, promise: lpromise })).kind, 'pending');
  await expectFail(async () => prove({ chain, promise: lpromise, a: { ...(await assess({ chain, store, promise: lpromise })), kind: 'late' }, prover: K.prover }), 'NoFault');
  await waitSlot(lp.issueSlot + BigInt(params.max_merge_slots) + 1n);
  const la = await assess({ chain, store, promise: lpromise });
  assert.equal(la.kind, 'late', la.detail);
  const pb = await balance(K.prover.publicKey);
  const lsig = await prove({ chain, promise: lpromise, a: la, prover: K.prover });
  const lgain = (await balance(K.prover.publicKey)) - pb;
  assert.ok(lgain > 0);
  step('drill late', { sig: lsig, prover_net_gain_lamports: lgain, early_proof: 'refused (NoFault)' });

  await indexer.poll();
  const fin = indexer.state;
  assert.equal(fin.faults.length, 3);
  report.final = { faults: fin.faults.map(f => ({ kind: f.kind, notary: f.notary, seq: f.seq, bounty: f.bounty, forfeited: f.forfeited })), fidelity_free: fin.pools.fidelity, fidelity_before_drills: fid0, programs: fin.programs, counters: fin.config };
  step('final', report.final);
  report.ok = true;
}

try { await main(); } catch (e) { report.ok = false; report.error = `${e.code || ''} ${e.message}`; report.logs = e.logs?.slice(-12); console.error(e); process.exitCode = 1; }
fs.writeFileSync(path.join(run, 'drill-report.json'), JSON.stringify(report, (k, v) => (typeof v === 'bigint' ? v.toString() : v), 1));
say(report.ok ? 'DRILL OK' : 'DRILL FAILED');
