// The lab's hook: one receipt verified by the example consumer's CPI into apostille::verify on a LOCAL validator.
//   node program/test/lab-cpi.mjs <receipt-id> [--log http://127.0.0.1:5892] [--rpc http://127.0.0.1:44899]
// Reads the receipt bytes, its batch path and (once folded) its epoch path from the log API (`GET /log/proof/:id`), sends
// `consumer.check` (it CPIs `verify`, with the cosigners' Witness accounts so their bonds are summed), and prints one JSON object as its
// last line: {ok, id, notary, seq, index, leaf, grade, witnesses, witnessed, signers, signers_bond, via_epoch, tx, cu, error}.
// The validator must have `apostille` and the consumer (target/deploy/consumer.so at its program id) loaded. Local URLs only.
import { web3, makeAp, makeSender, isLocal } from '../ops.mjs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
const { BN } = require('@coral-xyz/anchor');
const { Connection, Keypair, PublicKey } = web3;

const here = path.dirname(fileURLToPath(import.meta.url));
const args = process.argv.slice(2);
const opt = (n, d) => { const i = args.indexOf('--' + n); return i < 0 ? d : args[i + 1]; };
const id = args.find(a => !a.startsWith('--') && args[args.indexOf(a) - 1]?.startsWith('--') !== true);
const LOG = opt('log', process.env.APOSTILLE_LOG_API || 'http://127.0.0.1:5892');
const RPC = opt('rpc', process.env.APOSTILLE_RPC || 'http://127.0.0.1:44899');
const out = o => { console.log(JSON.stringify(o)); process.exit(o.ok ? 0 : 1); };
if (!id) out({ ok: false, error: 'usage: node program/test/lab-cpi.mjs <receipt-id> [--log url] [--rpc url]' });
if (!isLocal(RPC)) out({ ok: false, id, error: `not a local RPC: ${RPC}` });

try {
  const r = await fetch(`${LOG}/log/proof/${encodeURIComponent(id)}`, { signal: AbortSignal.timeout(15000) });
  if (!r.ok) out({ ok: false, id, error: `log API answered ${r.status}` });
  const p = await r.json();
  if (!p.proof) out({ ok: false, id, error: 'no proof yet (the batch is not posted or failed its checks)', checks: p.checks });
  const conn = new Connection(RPC, 'confirmed');
  const payer = Keypair.generate();
  await conn.confirmTransaction(await conn.requestAirdrop(payer.publicKey, 1e9), 'confirmed');
  const ap = makeAp(conn, payer.publicKey);
  const cons = makeAp(conn, payer.publicKey, path.join(here, '..', 'idl', 'consumer.json'));
  if (!(await conn.getAccountInfo(cons.PID))) out({ ok: false, id, error: `the consumer ${cons.PID.toBase58()} is not loaded on ${RPC}` });
  const notary = new PublicKey(p.notary);
  const N = await ap.fetch('notary', ap.K.notary(notary));
  if (!N) out({ ok: false, id, error: 'no such notary on this chain' });
  const fromHex = h => [...Buffer.from(h, 'hex')];
  let epoch = null, ep = null;
  if (p.epoch) {
    epoch = ap.K.epoch(notary, Number(p.epoch.n));
    ep = { batchSize: Number(p.epoch.batch_size), postedSlot: new BN(String(p.epoch.posted_slot)), cosigns: Number(p.epoch.cosigns), signersHash: fromHex(p.epoch.signers_hash), path: p.epoch.path.map(fromHex) };
  }
  const witnesses = ((p.batch && p.batch.cosigns) || []).map(c => ap.K.witness(new PublicKey(c.witness)));
  const ix = await cons.m.check(Buffer.from(p.receipt_hex, 'hex'), p.proof.path.map(fromHex), ep)
    .accountsPartial({ apostille: ap.PID, config: ap.K.config, notary: ap.K.notary(notary), batchLog: N.batchLog, epoch })
    .remainingAccounts(witnesses.map(pubkey => ({ pubkey, isWritable: false, isSigner: false }))).instruction();
  // simulate for the return data, then send for the transaction
  const { blockhash } = await conn.getLatestBlockhash('confirmed');
  const tx = new web3.VersionedTransaction(new web3.TransactionMessage({ payerKey: payer.publicKey, recentBlockhash: blockhash, instructions: [web3.ComputeBudgetProgram.setComputeUnitLimit({ units: 600_000 }), ix] }).compileToV0Message());
  const sim = (await conn.simulateTransaction(tx, { sigVerify: false })).value;
  if (sim.err) out({ ok: false, id, error: JSON.stringify(sim.err), logs: (sim.logs || []).slice(-6) });
  // the consumer's `Checked` event carries what verify returned (grade, witnesses, signers' bond)
  const ev = (sim.logs || []).map(l => l.startsWith('Program data: ') ? l.slice(14) : null).filter(Boolean).map(d => { try { return cons.program.coder.events.decode(d); } catch { return null; } }).find(e => e && e.name === 'checked');
  const sig = await makeSender(conn, payer.publicKey, { local: true, signer: payer, quiet: true })([ix], 'lab check', { units: 600_000 });
  const c = ev ? ev.data : {};
  out({
    ok: true, id, notary: p.notary, seq: Number(p.seq), index: Number(p.index), leaf: p.leaf,
    grade: c.grade ?? null, witnesses: c.witnesses ?? null, witnessed: p.batch ? (p.batch.cosigns || []).length >= (p.batch.quorum ?? 3) : false,
    signers: ((p.batch && p.batch.cosigns) || []).map(x => x.witness), signers_bond: c.signersBond !== undefined ? String(c.signersBond) : null,
    via_epoch: c.viaEpoch ?? !!ep, tx: sig, cu: sim.unitsConsumed,
  });
} catch (e) { out({ ok: false, id, error: String(e.message || e).slice(0, 300) }); }
