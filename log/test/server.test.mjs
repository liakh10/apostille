import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import { randomBytes } from 'node:crypto';
import { DirStore, HttpStore, batchPath } from '../lib/store.mjs';
import { SimNotary } from '../lib/sim.mjs';
import { LogService } from '../lib/server.mjs';
import { readBatch, checkBatch } from '../lib/batch.mjs';
import { verifyInclusion, root as mroot } from '../lib/merkle.mjs';
import { batchLeaf, signersHash } from '../lib/receipt.mjs';
import { fromHex, fromB58, hex, b58 } from '../lib/bytes.mjs';
import { newKey } from './helpers.mjs';

test('log service: proofs by id and by leaf, epoch paths from the indexer state, raw mirror, refusals', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'apostille-srv-'));
  const store = new DirStore(path.join(dir, 'store'));
  const PROGRAM = randomBytes(32), DOMAIN = randomBytes(32);
  const key = newKey();
  const sim = new SimNotary({ store, programId: PROGRAM, domain: DOMAIN, key });
  const written = [];
  for (let s = 0n; s < 4n; s++) written.push(await sim.writeBatch(s, 3 + Number(s) * 5, { afterSlot: 1000n + s * 10n }));
  // an indexer state: all four landed, epoch 0 = seqs 0..1 (epoch_batches 2), batch 1 cosigned twice
  const st = { v: 1, slot: 5000, program_id: b58(PROGRAM), params: { epoch_batches: 2 }, config: { witness_quorum: 2 }, notaries: [{ pubkey: key.address, grade: 0, epoch_batches: 2, status: 'active' }], batches: {}, epochs: {} };
  written.forEach((w, s) => { st.batches[`${key.address}/${s}`] = { notary: key.address, seq: String(s), slot: 2000 + s, tx: 'sig' + s, root: hex(w.head.root), size: w.head.size, cosigns: [] }; });
  const wa = newKey().address, wb = newKey().address;
  st.batches[`${key.address}/1`].cosigns = [{ witness: wa, slot: 1 }, { witness: wb, slot: 2 }];
  const sh = s => signersHash(s === 1 ? [fromB58(wa), fromB58(wb)] : []);
  const eleaves = [0, 1].map(s => batchLeaf(BigInt(s), written[s].head.size, written[s].head.root, BigInt(2000 + s), s === 1 ? 2 : 0, sh(s)));
  st.epochs[`${key.address}/0`] = { notary: key.address, n: '0', root: hex(mroot(eleaves)), first_seq: '0', last_seq: '1', count: 2 };
  const stateFile = path.join(dir, 'state.json');
  fs.writeFileSync(stateFile, JSON.stringify(st));
  st.domain = b58(DOMAIN); fs.writeFileSync(stateFile, JSON.stringify(st));
  const svc = new LogService({ store, programId: PROGRAM, indexerFile: stateFile }); // the domain comes from the indexer state (base58)

  const b1 = written[1];
  const id = b58((await readBatch(store, key.address, 1n)).idsRaw.slice(16 * 4, 16 * 5));
  const p = await svc.proof(id);
  assert.equal(p.seq, '1'); assert.equal(p.index, 4);
  assert.ok(verifyInclusion(fromHex(p.leaf), p.index, p.proof.size, p.proof.path.map(x => fromHex(x)), b1.head.root));
  assert.equal(p.batch.root_matches, true);
  assert.equal(p.epoch.cosigns, 2);
  assert.equal(p.epoch.signers_hash, hex(sh(1)));
  assert.ok(verifyInclusion(batchLeaf(1n, p.epoch.batch_size, b1.head.root, BigInt(p.epoch.posted_slot), p.epoch.cosigns, fromHex(p.epoch.signers_hash)), p.epoch.index, p.epoch.size, p.epoch.path.map(x => fromHex(x)), fromHex(p.epoch.root)));
  const byLeaf = await svc.proof(hex(b1.leaves[2]));
  assert.equal(byLeaf.index, 2);
  const late = await svc.proof(b58((await readBatch(store, key.address, 3n)).idsRaw.slice(0, 16)));
  assert.equal(late.epoch, null, 'epoch 1 is not folded');
  assert.equal(await svc.proof('nope'), null);

  // over HTTP, and a witness reading the raw mirror sees the same batch
  const server = http.createServer(async (req, res) => { if (!(await svc.handle(req, res))) { res.writeHead(404); res.end(); } });
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${server.address().port}`;
  try {
    const head = await (await fetch(`${base}/log/head?notary=${key.address}`)).json();
    assert.equal(head.head.seq, '3');
    const bj = await (await fetch(`${base}/log/batch/${key.address}/2`)).json();
    assert.equal(bj.checks.ok, true); assert.equal(bj.leaves.length, 13);
    assert.equal((await fetch(`${base}/log/batch/2`)).status, 200);
    assert.equal((await fetch(`${base}/log/proof/${id}`)).status, 200);
    assert.equal((await fetch(`${base}/log/raw/..%2F..%2Fetc/passwd`)).status, 400);
    assert.equal((await fetch(`${base}/log/batch/${key.address}/x`)).status, 400);
    assert.equal((await fetch(`${base}/log/batch/${key.address}/2`, { method: 'POST' })).status, 405);
    const mirror = new HttpStore(`${base}/log/raw`);
    const mb = await readBatch(mirror, key.address, 2n);
    assert.ok(checkBatch({ programId: PROGRAM, domain: DOMAIN, notary: key.address, seq: 2n, batch: mb }).ok);
    assert.equal(await mirror.get(batchPath(key.address, 9n, 'head.json')), null);
  } finally { server.close(); }

  // a tampered closed batch is served with its problems and no proof
  const rp = path.join(dir, 'store', batchPath(key.address, 0n, 'receipts.bin'));
  const bytes = fs.readFileSync(rp); bytes[40] ^= 1; fs.writeFileSync(rp, bytes);
  const svc2 = new LogService({ store, programId: PROGRAM, domain: DOMAIN, indexerFile: stateFile });
  const bad = await svc2.proof(hex(written[0].leaves[0]));
  assert.equal(bad, null, 'the tampered leaf is no longer the leaf the store hashes to');
  const b0 = await svc2.batch(key.address, 0n);
  assert.equal(b0.ok, false);
});
