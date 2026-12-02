// fold_epoch at the launch epoch size (512 batches) measured on chain: the bench build (quick window floors, the launch ring of 1,024)
// posts 512 batches of one notary, then folds epoch 0 and checks its root against lib/bytes.mjs and its compute units against the
// 1,400,000 limit; then one receipt verifies through that epoch. Run through test/fold.sh. Writes .run/fold.txt.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';
import * as A from '../lib/bytes.mjs';
import { web3, makeAp, makeSender, loadKey, sleep, bs58 } from '../ops.mjs';
const require = createRequire(import.meta.url);
const { BN } = require('@coral-xyz/anchor');
const { Connection, Keypair } = web3;
const here = path.dirname(fileURLToPath(import.meta.url)), run = path.join(here, '.run');
const conn = new Connection('http://127.0.0.1:40899', 'confirmed');
let pass = 0, total = 0;
const ok = (c, n, x = '') => { total++; if (c) { pass++; console.log('  ok   ' + n); } else console.log('  FAIL ' + n + '  ' + String(x).slice(0, 600)); };
const admin = loadKey(path.join(run, 'authority.json'));
await conn.confirmTransaction(await conn.requestAirdrop(admin.publicKey, 100e9), 'confirmed');
const ap = makeAp(conn, admin.publicKey), { K, PID, m } = ap;
const send = makeSender(conn, admin.publicKey, { local: true, signer: admin, quiet: true });
const slot = () => conn.getSlot('confirmed');
const DOMAIN = Buffer.from(bs58.decode(await conn.getGenesisHash()));
await send([await m.initConfig([...DOMAIN]).accountsPartial({ admin: admin.publicKey, config: K.config, witnessPool: K.pool(1), fidelity: K.pool(2), treasury: K.pool(3), programData: K.programData }).instruction()], 'init');
const c = await ap.fetch('config', K.config);
await send([await m.setParams({ ...c.params, batchSlots: new BN(1), notaryDelay: new BN(2), cosignWindow: new BN(3), cosignDelay: new BN(1) }).accountsPartial({ admin: admin.publicKey, config: K.config }).instruction()], 'params');
const nk = Keypair.generate(), log = Keypair.generate();
await send([await ap.createBatchLogIx(admin.publicKey, log.publicKey, 'launch'), await m.proposeNotary(nk.publicKey, 0, Array(32).fill(0), Array(32).fill(0), admin.publicKey).accountsPartial({ admin: admin.publicKey, config: K.config, notary: K.notary(nk.publicKey), batchLog: log.publicKey, measurement: null }).instruction()], 'propose', { extra: [log] });
while ((await slot()) < (await ap.fetch('notary', K.notary(nk.publicKey))).activateAfterSlot) await sleep(200);
await send([await m.activateNotary().accountsPartial({ config: K.config, notary: K.notary(nk.publicKey), measurement: null }).instruction()], 'activate');
const E = 512, batches = [];
let last = 0;
for (let s = 0; s < E; s++) {
  const receipts = [0, 1].map(i => A.encodeReceipt({ notary: nk.publicKey.toBuffer(), batch_seq: s, leaf_index: i, provider_id: 1, endpoint_id: 1, model_requested: 'm', model_reported: 'm', request_commit: A.sha256('q' + s), response_commit: A.sha256('r' + s), usage_in: 1, usage_out: 1, provider_request_id_hash: Buffer.alloc(32), tls_spki_hash: Buffer.alloc(32), after_blockhash: Buffer.alloc(32), after_slot: 1, t_start_ms: 0, t_end_ms: 0, tab: Buffer.alloc(32), flags: 2 }));
  const leaves = receipts.map(A.leafHash), root = A.merkleRoot(leaves);
  batches.push({ receipts, leaves, root });
  while ((await slot()) <= last) await sleep(50);
  const ps = await send([ap.ed25519(nk, A.headMsg(PID, DOMAIN, nk.publicKey, s, 2, root, 1, 1)), await m.postBatch(new BN(s), [...root], 2, new BN(1), new BN(1)).accountsPartial({ payer: admin.publicKey, config: K.config, notary: K.notary(nk.publicKey), batchLog: log.publicKey, instructions: K.instructions }).instruction()], 'post ' + s);
  last = (await conn.getSignatureStatuses([ps])).value[0].slot;
  if (s % 64 === 63) console.log(`  posted ${s + 1}/${E}`);
}
await sleep(3000);
const sig = await send([await m.foldEpoch(new BN(0)).accountsPartial({ payer: admin.publicKey, config: K.config, notary: K.notary(nk.publicKey), batchLog: log.publicKey, epoch: K.epoch(nk.publicKey, 0) }).instruction()], 'fold', { units: 1_400_000 });
const tx = await conn.getTransaction(sig, { maxSupportedTransactionVersion: 1, commitment: 'confirmed' });
const cu = tx.meta.computeUnitsConsumed;
const L = await ap.batchLog(log.publicKey);
const leaves = batches.map((b, s) => { const e = L.find(s); return A.batchLeaf(s, 2, b.root, e.postedSlot, e.cosigns, e.signersHash); });
const EP = await ap.fetch('epoch', K.epoch(nk.publicKey, 0));
ok(EP && Buffer.from(EP.root).equals(A.merkleRoot(leaves)) && EP.count === E, `fold_epoch of 512 batches: root = lib/bytes.mjs`);
ok(cu < 1_400_000, `fold_epoch of 512 batches fits one transaction: ${cu} CU of 1,400,000`);
fs.writeFileSync(path.join(run, 'fold-cu.txt'), `${cu}\n`);
// a receipt of batch 300 through epoch 0 (the batch is still in the ring, so verify one-hop; the epoch path is checked offline here)
const at = 300, e = L.find(at);
const ep = A.inclusionProof(at, leaves);
ok(A.rootFromProof(at, E, leaves[at], ep).equals(Buffer.from(EP.root)) && e, 'epoch path of batch 300 recomputes offline');
fs.writeFileSync(path.join(run, 'fold.txt'), `${pass}/${total}\n`);
console.log(`\napostille fold: ${pass}/${total} (fold ${cu} CU)`);
process.exit(pass === total ? 0 : 1);
