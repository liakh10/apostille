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
import { DrillKit, DRILL_PARAMS } from '../../lib/drillkit.mjs';
import { Settler } from '../../lib/settler.mjs';
import http from 'node:http';
import { readBatch, splitReceipts } from '../../lib/batch.mjs';
import { headMsg, leafOf, batchLeaf, reserveMsg } from '../../lib/receipt.mjs';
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
const kit = new DrillKit({ rpc: RPC, run, idl, storeDir: path.join(data, 'log') });
const store = kit.store;
const admin = kit.admin;
const K = { ...kit.K, H: kit.key('H'), Q: kit.key('Q'), L: kit.key('L') };
const simKey = kp => kit.simKey(kp);
let DOMAIN = null;
const waitSlot = t => kit.waitSlot(t);
const balance = pub => kit.balance(pub);
const expectFail = async (f, code) => { try { await f(); } catch (e) { const m = `${e.code || ''} ${e.message} ${(e.logs || []).join(' ')}`; if (code && !m.includes(code)) throw new Error(`expected ${code}, got ${m.slice(0, 300)}`); return m; } throw new Error(`expected a failure${code ? ` (${code})` : ''}`); };

async function setup() {
  const p = await kit.ensureConfig();
  for (const [k, v] of Object.entries(DRILL_PARAMS)) assert.equal(String(p[k]), String(v), `param ${k}`);
  step('config', { program: program.toBase58(), admin: admin.publicKey.toBase58(), witness_bond: String(p.witness_bond), fee_per_call: String(p.fee_per_call) });
  return p;
}
const addNotary = kp => kit.addNotary(kp);
const bond = (kp, _id, calls) => kit.bond(kp, calls);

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
  DOMAIN = await chain.domain();
  assert.equal(hex(DOMAIN), hex(await chain.genesisDomain()), 'Config.domain = this cluster\'s genesis hash');
  const logs = {};
  for (const n of ['H', 'Q', 'L']) logs[n] = await addNotary(K[n]);
  step('notaries activated by the batcher after the notice', Object.fromEntries(Object.entries(logs).map(([k]) => [k, K[k].publicKey.toBase58()])));
  for (const [i, n] of ['H', 'Q', 'L'].entries()) {
    const b = await bond(K[n], i + 1, 1000);
    assert.ok(BigInt(b.bond) > 0n, 'the settle filled the bond');
  }
  const fid0 = await balance(chain.poolPda(2));
  step('bonded by settled tabs', { fidelity_lamports: fid0 });

  // ---- the honest flow ----
  const H = new SimNotary({ store, programId: program.toBytes(), domain: DOMAIN, key: simKey(K.H) });
  let slot = BigInt(await chain.slot());
  const written = [];
  for (let s = 0n; s < 4n; s++) written.push(await H.writeBatch(s, [5, 9, 16, 3][Number(s)], { afterSlot: slot - 12n }));
  const batcher = new Batcher({ chain, store, notary: K.H.publicKey.toBase58(), payer: K.ops, statusFile: path.join(data, 'batcher-H.json') });
  const posted = await kit.postAll(batcher, 4);
  assert.equal(posted.length, 4);
  step('batcher posted', { seqs: posted.map(p => p.seq), signed_head: chain.postBatchByHead });
  // a tampered head never posts
  await expectFail(() => chain.send(chain.postBatchIxs({ payer: K.ops.publicKey, notary: K.H.publicKey.toBase58(), head: { ...written[0].head, seq: 4n }, headMessage: headMsg(program.toBytes(), DOMAIN, K.H.publicKey.toBytes(), { ...written[0].head, seq: 4n }), batchLog: logs.H }), [K.ops]));

  const mkWitness = (kp, owner, name, zeroEverySlots = 0) => new Witness({ chain, store, key: kp, owner: owner?.publicKey?.toBase58(), zeroEverySlots, indexer: new Indexer({ chain, stateFile: path.join(data, `${name}-events.json`) }), stateFile: path.join(data, `${name}.json`) });
  const W1 = mkWitness(K.w1, K.w1owner, 'w1'), W2 = mkWitness(K.w2, null, 'w2');
  await kit.cosignOpen((await chain.batchLog(logs.H)).entry(3n).posted_slot);
  const r1 = await W1.step(), r2 = await W2.step();
  assert.equal(r1.cosigned.length, 4); assert.equal(r2.cosigned.length, 4);
  step('two witnesses cosigned', { w1: r1.cosigned.map(c => `${c.seq}:${c.sample}`), w2: r2.cosigned.map(c => `${c.seq}:${c.sample}`) });
  const again = await W1.step();
  assert.equal(again.cosigned.length, 0, 'no double cosign');

  // A2-18: a third witness with a rate limit on zero-budget batches: batch 0 carries H's settled witness share (cosigned), batch 1 is
  // the one zero-budget cosign it allows in the window, batches 2 and 3 are skipped (no fee paid)
  await kit.topUp(kit.key('w3'));
  const W3 = mkWitness(kit.key('w3'), null, 'w3', 100000);
  const r3 = await W3.step();
  assert.deepEqual(r3.cosigned.map(c => c.seq), ['0', '1']);
  assert.deepEqual(r3.skipped.map(c => c.seq), ['2', '3']);
  step('A2-18 zero-budget batches skipped', { cosigned: r3.cosigned.map(c => c.seq), skipped: r3.skipped.map(c => c.seq) });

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
  assert.equal(st.domain, await chain.read(c => c.getGenesisHash()), 'indexer state.domain = base58 genesis hash (api/v1 reads it)');
  const ringNow = await chain.batchLog(logs.H);
  for (let s = 0; s < 4; s++) {
    const b = st.batches[`${K.H.publicKey.toBase58()}/${s}`];
    assert.equal(b.cosigns.length, s < 2 ? 3 : 2, `batch ${s}: W1, W2 (+ W3 on the two it took)`);
    assert.equal(b.signers_hash, hex(ringNow.entry(BigInt(s)).signers_hash), 'the indexer follows the on-chain cosigner chain');
  }
  assert.equal(Object.keys(st.epochs).length, 2);
  const b0 = st.batches[`${K.H.publicKey.toBase58()}/0`];
  assert.ok(b0.cosigns.every(c => BigInt(c.credit) > 0n), 'AP-26: batch 0 carries the witness share H settled, its cosigners earn');
  assert.ok(st.batches[`${K.H.publicKey.toBase58()}/1`].cosigns.every(c => BigInt(c.credit) === 0n), 'nothing settled since: batch 1 pays 0');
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
  assert.equal(hex(vr.leaf), leafHex); assert.equal(vr.witnesses, 2);
  assert.equal(ret.length, 401, 'VerifyResult version 2 is 401 bytes'); assert.equal(vr.version, 2);
  assert.equal(vr.signers_known, true); assert.equal(vr.signers_n, 2); assert.deepEqual([...vr.signers].slice(0, 2), [0, 1]);
  assert.equal(vr.notary_status, 1); assert.equal(vr.notary_faulted, false); assert.equal(vr.notary_fault_seq, 2n ** 64n - 1n);
  assert.equal(vr.notary_index, (await chain.notary(K.H.publicKey)).index); assert.equal(vr.witness_budget, 0n, 'batch 2 carried no witness budget');
  const ns = await chain.notaryStatus(K.H.publicKey, K.prover.publicKey);
  assert.equal(ns.raw.length, 79); assert.equal(ns.version, 1); assert.equal(ns.status, 1); assert.equal(ns.faulted, false); assert.equal(ns.next_seq, 4n);
  assert.equal(BigInt(vr.signers_bond), 2n * BigInt(params.witness_bond), 'FZ-08: the cosigners\' bonds at cosign time'); assert.equal(vr.witnessed, false, 'quorum is 3 at launch params; two witnesses here');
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
  step('proofs', { log_proof: 'ok', verify_one_hop: { version: vr.version, witnesses: vr.witnesses, signers: [...vr.signers].slice(0, vr.signers_n), notary_status: ns.status, signers_bond: String(vr.signers_bond), grade: vr.grade, before_slot: String(vr.before_slot) }, verify_epoch_hop: 'ok', bad_path: 'refused', consumer_cpi: csig });

  // ---- A2-01: no on-chain spacing; the batcher posted the four closed batches in one step, and reports the lag ----
  {
    const rg = await chain.batchLog(logs.H);
    const span = rg.entry(3n).posted_slot - rg.entry(0n).posted_slot;
    assert.ok(span <= 12n, `four closed batches post back to back: ${span} slots`);
    assert.equal(batcher.status.lag.alert, false);
    step('posts at once', { span_slots: String(span), lag: batcher.status.lag });
  }

  // ---- A2-14: the settler settles a tab from the gateway's signed meter (here a mock /meter built with the gateway's own bytes) ----
  {
    const { settleMessage } = await import('../../../gateway/src/meter.mjs');
    const tid = 4242n, tab = chain.tabPda(K.user.publicKey, tid);
    await chain.send([chain.ix('open_tab', { id: tid, deposit: BigInt(LAMPORTS_PER_SOL), session_key_hash: new Uint8Array(32), daily_cap: BigInt(LAMPORTS_PER_SOL), min_grade: 0 },
      { owner: K.user.publicKey, config: chain.configPda, tab, system_program: SystemProgram.programId })], [K.user]);
    const opened = (await chain.decoded('Tab', tab)).opened_slot;
    let counts = { paid: 120n, exempt: 0n, tin: 12000n, tout: 4800n, root: randomBytes(32) };
    const feeR = BigInt(params.fee_per_call), reservedR = 300n * feeR; // the notary reserved 300 calls' worth of the deposit (the program's cap is 500 unspent, FZ-17)
    const rmsg = reserveMsg({ programId: program.toBytes(), domain: DOMAIN, tab: tab.toBytes(), generation: BigInt(opened), reserved: reservedR });
    const srv = http.createServer((req, res) => {
      const msg = settleMessage({ programId: program.toBytes(), domain: DOMAIN, tab: tab.toBytes(), generation: opened, paid: counts.paid, exempt: counts.exempt, tokensIn: counts.tin, tokensOut: counts.tout, meterRoot: counts.root });
      res.end(JSON.stringify({ tab: tab.toBase58(), notary: K.H.publicKey.toBase58(), generation: String(opened), paid_calls: String(counts.paid), exempt_calls: '0', tokens_in: String(counts.tin), tokens_out: String(counts.tout),
        meter_root: hex(counts.root), settle_msg: hex(msg), settle_sig: hex(simKey(K.H).sign(msg)), reserve: { reserved: String(reservedR), reserve_msg: hex(rmsg), reserve_sig: hex(simKey(K.H).sign(rmsg)) } }));
    });
    await new Promise(r => srv.listen(0, '127.0.0.1', r));
    const settler = new Settler({ chain, notary: K.H.publicKey.toBase58(), gateway: `http://127.0.0.1:${srv.address().port}`, payer: K.ops, stateFile: path.join(data, 'settler.json'), threshold: 100n });
    const fee = BigInt(params.fee_per_call);
    const s1 = await settler.step([tab.toBase58()]);
    assert.deepEqual(s1.map(x => x.why), ['threshold']);
    assert.equal(settler.reservedNow.length, 1, 'the signed reservation went on chain before the settle');
    const m1 = (await chain.decoded('Tab', tab)).meters.find(m => Number(m.notary) !== 0);
    assert.equal(BigInt(m1.reserved), reservedR); assert.equal(BigInt(m1.charged), 120n * fee);
    assert.equal(BigInt((await chain.decoded('Tab', tab)).settled), 120n * fee);
    counts = { ...counts, paid: 130n, root: randomBytes(32) };
    assert.equal((await settler.step([tab.toBase58()])).length, 0, '10 unsettled calls, under the threshold, not a day yet: waits');
    // three quarters of the unspent reservation (180 calls) taken by unsettled calls: settle so the gateway can reserve again
    const lazy = new Settler({ chain, notary: K.H.publicKey.toBase58(), gateway: `http://127.0.0.1:${srv.address().port}`, payer: K.ops, threshold: 100000n });
    assert.equal((await lazy.step([tab.toBase58()])).length, 0, '10 of 180: plenty of room');
    counts = { ...counts, paid: 260n, root: randomBytes(32) };
    const s2 = await lazy.step([tab.toBase58()]);
    assert.deepEqual(s2.map(x => x.why), ['reservation']);
    assert.equal(BigInt((await chain.decoded('Tab', tab)).settled), 260n * fee);
    // a reservation over the program's cap is refused on chain (FZ-17) and does not stop the settles
    const over = 260n * fee + 501n * fee;
    const omsg = reserveMsg({ programId: program.toBytes(), domain: DOMAIN, tab: tab.toBytes(), generation: BigInt(opened), reserved: over });
    await expectFail(() => chain.send(chain.reserveIxs({ notary: K.H.publicKey, tab, reserved: over, msg: omsg, sig: simKey(K.H).sign(omsg) }), [K.ops]), 'NoAllowance');
    counts = { ...counts, paid: 310n, root: randomBytes(32) };
    await chain.send([chain.ix('request_close', {}, { owner: K.user.publicKey, config: chain.configPda, tab })], [K.user]);
    const s3 = await settler.step([tab.toBase58()]);
    assert.deepEqual(s3.map(x => x.why), ['closing']);
    assert.equal(settler.reservedNow.length, 0, 'the reservation is already on chain');
    // the mock notary admitted 310 calls on a reservation of 300: a settle never moves more than the unspent reservation
    assert.equal(BigInt((await chain.decoded('Tab', tab)).settled), 300n * fee);
    // a forged meter (signature by another key) is never relayed
    const bad = new Settler({ chain, notary: K.Q.publicKey.toBase58(), gateway: `http://127.0.0.1:${srv.address().port}`, payer: K.ops, threshold: 1n });
    assert.equal((await bad.step([tab.toBase58()])).length, 0);
    srv.close();
    step('settler', { reserved_lamports: String(reservedR), settles: [s1[0].why, s2[0].why, s3[0].why], over_cap_reserve: 'refused (NoAllowance)', settled_lamports: String(300n * fee), over_admitted_calls_left_unsettled: 10 });
  }

  // ---- drill 1: omission. H promises leaf L at (4, 2), posts a batch holding another leaf there ----
  slot = BigInt(await chain.slot());
  const w4 = await H.writeBatch(4n, 6, { afterSlot: slot - 12n, mutate: (i, r) => (i === 2 ? { ...r, usage_out: r.usage_out + 1 } : null) });
  const p4 = await kit.postAll(batcher, 1);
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
  const nsH = await chain.notaryStatus(K.H.publicKey, K.prover.publicKey);
  assert.equal(nsH.status, 3); assert.equal(nsH.faulted, true); assert.equal(nsH.fault_seq, 4n); assert.equal(nsH.fault_kind, 1);
  assert.ok(proverGain > 0, `the prover was paid (net of fee): ${proverGain}`);
  // the substituted leaf at seq 4 no longer verifies; seq 2 (before the fault) still does
  const sub = splitReceipts((await readBatch(store, K.H.publicKey.toBase58(), 4n)).receiptsRaw)[2];
  const t4 = (await svc.batch(K.H.publicKey.toBase58(), 4n));
  const s4 = await simulateReturn([chain.ix('verify', { receipt: sub, proof: (await import('../../lib/merkle.mjs')).inclusionPath(t4.leaves, 2), epoch_proof: null }, verifyAccounts(K.H.publicKey, logs.H))], K.prover);
  assert.notEqual(s4.err, null, 'verify refuses the faulted seq');
  assert.equal((await simulateReturn([vix], K.prover)).err, null, 'earlier receipts keep verifying');
  await expectFail(() => prove({ chain, promise, a, prover: K.prover }));
  step('drill omission', { sig: osig, prover_net_gain_lamports: proverGain, fault_seq: String(nH.fault_seq), forged_leaf_verify: 'refused', earlier_receipts: 'verify', second_proof: 'refused' });

  // ---- A2-17: exempt calls settle with the owner's Holder; A2-16: the settler frees the faulted H's meter slot on the tab ----
  {
    const TOKEN = new PublicKey('TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA');
    const mint = Keypair.generate(), acct = Keypair.generate();
    const rentM = await kit.conn.getMinimumBalanceForRentExemption(82), rentA = await kit.conn.getMinimumBalanceForRentExemption(165);
    const ixd = (...b) => Buffer.from(concat(...b));
    const tix = (data, keys) => new web3.TransactionInstruction({ programId: TOKEN, data, keys });
    await chain.send([
      SystemProgram.createAccount({ fromPubkey: admin.publicKey, newAccountPubkey: mint.publicKey, lamports: rentM, space: 82, programId: TOKEN }),
      tix(ixd(Uint8Array.of(20, 6), admin.publicKey.toBytes(), Uint8Array.of(0)), [{ pubkey: mint.publicKey, isSigner: false, isWritable: true }]),
      SystemProgram.createAccount({ fromPubkey: admin.publicKey, newAccountPubkey: acct.publicKey, lamports: rentA, space: 165, programId: TOKEN }),
      tix(ixd(Uint8Array.of(18), K.user.publicKey.toBytes()), [{ pubkey: acct.publicKey, isSigner: false, isWritable: true }, { pubkey: mint.publicKey, isSigner: false, isWritable: false }]),
      tix(ixd(Uint8Array.of(7), u64le(2_000_000_000_000n)), [{ pubkey: mint.publicKey, isSigner: false, isWritable: true }, { pubkey: acct.publicKey, isSigner: false, isWritable: true }, { pubkey: admin.publicKey, isSigner: true, isWritable: false }]),
    ], [admin, mint, acct]);
    await chain.send([chain.ix('set_root_mint', {}, { admin: admin.publicKey, config: chain.configPda, mint: mint.publicKey })], [admin]);
    // a fresh notary X meters the tab (H is faulted now: its slot on the old tab is freed below)
    const X = await kit.freshNotary();
    const tid = 777n, tab = chain.tabPda(K.user.publicKey, tid);
    await chain.send([chain.ix('open_tab', { id: tid, deposit: BigInt(LAMPORTS_PER_SOL), session_key_hash: new Uint8Array(32), daily_cap: BigInt(LAMPORTS_PER_SOL), min_grade: 0 },
      { owner: K.user.publicKey, config: chain.configPda, tab, system_program: SystemProgram.programId })], [K.user]);
    await chain.send([chain.ix('refresh_exempt', {}, { payer: K.user.publicKey, config: chain.configPda, tab, holder: chain.holderPda(K.user.publicKey), token_account: acct.publicKey, system_program: SystemProgram.programId })], [K.user]);
    const opened = (await chain.decoded('Tab', tab)).opened_slot;
    const { settleMessage } = await import('../../../gateway/src/meter.mjs');
    const root = randomBytes(32);
    const srv = http.createServer((req, res) => {
      const msg = settleMessage({ programId: program.toBytes(), domain: DOMAIN, tab: tab.toBytes(), generation: opened, paid: 4n, exempt: 3n, tokensIn: 700n, tokensOut: 280n, meterRoot: root });
      const rm = reserveMsg({ programId: program.toBytes(), domain: DOMAIN, tab: tab.toBytes(), generation: BigInt(opened), reserved: 4n * BigInt(params.fee_per_call) });
      res.end(JSON.stringify({ tab: tab.toBase58(), notary: X.kp.publicKey.toBase58(), generation: String(opened), paid_calls: '4', exempt_calls: '3', tokens_in: '700', tokens_out: '280', meter_root: hex(root), settle_msg: hex(msg), settle_sig: hex(simKey(X.kp).sign(msg)),
        reserve: { reserved: String(4n * BigInt(params.fee_per_call)), reserve_sig: hex(simKey(X.kp).sign(rm)) } }));
    });
    await new Promise(r => srv.listen(0, '127.0.0.1', r));
    const exBefore = (await chain.config()).counters.calls_exempt;
    const sx = new Settler({ chain, notary: X.kp.publicKey.toBase58(), gateway: `http://127.0.0.1:${srv.address().port}`, payer: K.ops, threshold: 1n });
    const sr = await sx.step([tab.toBase58()]);
    srv.close();
    assert.equal(sr.length, 1);
    const exAfter = (await chain.config()).counters.calls_exempt;
    assert.equal(BigInt(exAfter) - BigInt(exBefore), 3n, 'A2-17: the 3 exempt calls counted (Holder passed)');
    assert.equal((await chain.decoded('Holder', chain.holderPda(K.user.publicKey))).used_today, 3);
    // A2-16: H (faulted in drill 1) still holds a meter slot on the settler test tab 4242: the crank frees it
    const t4242 = chain.tabPda(K.user.publicKey, 4242n);
    await indexer.poll();
    const hTag = Number((await chain.notary(K.H.publicKey)).index) + 1;
    assert.ok((await chain.decoded('Tab', t4242)).meters.some(m => Number(m.notary) === hTag), 'H holds a slot on tab 4242');
    const freed = await sx.freeMeters([t4242.toBase58()], indexer.state.notaries);
    assert.deepEqual(freed.map(f => f.notary), [K.H.publicKey.toBase58()]);
    assert.ok(!(await chain.decoded('Tab', t4242)).meters.some(m => Number(m.notary) === hTag), 'the slot is free');
    assert.equal((await sx.freeMeters([t4242.toBase58(), tab.toBase58()], indexer.state.notaries)).length, 0, 'nothing more to free (X is active)');
    step('A2-17 holder exempt settle, A2-16 free_meter crank', { exempt_counted: String(BigInt(exAfter) - BigInt(exBefore)), freed: freed.length });
  }

  // ---- drill 2: equivocation. Q publishes a signed head for seq 0 and posts another root for the same seq ----
  const Q = new SimNotary({ store, programId: program.toBytes(), domain: DOMAIN, key: simKey(K.Q) });
  slot = BigInt(await chain.slot());
  const wq = await Q.writeBatch(0n, 4, { afterSlot: slot - 12n });
  const other = Q.signHead({ ...wq.head, root: randomBytes(32) });
  await chain.send(chain.postBatchIxs({ payer: K.ops.publicKey, notary: K.Q.publicKey.toBase58(), head: other, headMessage: headMsg(program.toBytes(), DOMAIN, K.Q.publicKey.toBytes(), other), batchLog: logs.Q }), [K.ops]);
  const ownerBefore = await balance(K.w1owner.publicKey);
  await kit.cosignOpen(await chain.slot());
  const rq = await W1.step();
  assert.equal(rq.proven.length, 1, `witness proved: ${JSON.stringify(rq)}`);
  const ownerGain = (await balance(K.w1owner.publicKey)) - ownerBefore;
  assert.ok(ownerGain > 0);
  assert.equal((await chain.notary(K.Q.publicKey)).status, 3);
  const rq2 = await W2.step();
  assert.equal(rq2.cosigned.length, 0, 'nobody cosigns the contradicted batch');
  step('drill equivocation', { sig: rq.proven[0].sig, witness_owner_gain_lamports: ownerGain, w1_findings: W1.state.findings.map(f => f.code) });

  // ---- drill 3: late. L issues promises for seq 0 and never posts the batch ----
  const L = new SimNotary({ store, programId: program.toBytes(), domain: DOMAIN, key: simKey(K.L) });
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

  // ---- drill 4: omission through the epoch (FZ-10). R forges batch 0, then posts 17 more so batch 0 leaves the 16-batch ring ----
  const R = await kit.freshNotary();
  slot = BigInt(await chain.slot());
  const wr = await R.sim.writeBatch(0n, 4, { afterSlot: slot - 12n, mutate: (i, r) => (i === 1 ? { ...r, usage_in: r.usage_in + 7 } : null) });
  for (let q = 1n; q < 18n; q++) await R.sim.writeBatch(q, 2, { afterSlot: slot - 12n });
  const rb = new Batcher({ chain, store, notary: R.kp.publicKey.toBase58(), payer: K.ops });
  const rc = new EpochCrank({ chain, payer: K.crank });
  for (let t = Date.now(); ; ) {
    try { await rb.step(); } catch (e) { if (!/FoldFirst/.test(`${e.code} ${e.message}`)) throw e; }
    await rc.step(R.kp.publicKey.toBase58());
    if (BigInt((await chain.notary(R.kp.publicKey)).next_seq) >= 18n) break;
    if (Date.now() - t > 120000) throw new Error('the 18 batches did not post');
    await sleep(200);
  }
  const rring = await chain.batchLog(R.batchLog);
  assert.equal(rring.entry(0n), null, 'batch 0 left the ring');
  await indexer.poll();
  const rpromise = { receipt: wr.promised[1].bytes, issueSlot: wr.promised[1].issueSlot, sig: wr.promised[1].sig };
  assert.equal((await assess({ chain, store, promise: rpromise })).kind, 'pending', 'without the epoch facts it cannot be shown');
  const ra = await assess({ chain, store, promise: rpromise, indexerState: indexer.state });
  assert.equal(ra.kind, 'omission', ra.detail); assert.ok(ra.old && ra.epoch);
  const rpb = await balance(K.prover.publicKey);
  const rsig = await prove({ chain, promise: rpromise, a: ra, prover: K.prover });
  const rgain = (await balance(K.prover.publicKey)) - rpb;
  assert.ok(rgain > 0);
  assert.equal((await chain.notary(R.kp.publicKey)).status, 3);
  step('drill omission through the epoch', { sig: rsig, prover_net_gain_lamports: rgain, epoch: ra.epoch.toBase58() });

  await indexer.poll();
  const fin = indexer.state;
  assert.equal(fin.faults.length, 4);
  report.final = { faults: fin.faults.map(f => ({ kind: f.kind, notary: f.notary, seq: f.seq, bounty: f.bounty, forfeited: f.forfeited })), fidelity_free: fin.pools.fidelity, fidelity_before_drills: fid0, programs: fin.programs, counters: fin.config };
  step('final', report.final);
  report.ok = true;
}

try { await main(); } catch (e) { report.ok = false; report.error = `${e.code || ''} ${e.message}`; report.logs = e.logs?.slice(-12); console.error(e); process.exitCode = 1; }
fs.writeFileSync(path.join(run, 'drill-report.json'), JSON.stringify(report, (k, v) => (typeof v === 'bigint' ? v.toString() : v), 1));
say(report.ok ? 'DRILL OK' : 'DRILL FAILED');
