// Audit A2-08: a failed log write never leaves a seq without a head, never ends the process, and never hands out a promise whose leaf
// is not on disk. Transient errors are retried (files rolled back to the last durable sizes first); persistent ones close the batch
// short (head over the durable prefix) and the next call opens the next seq; a restart signs every headless seq, not only the last.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { NotaryLog, loadBatch } from '../src/log.mjs';
import { loadNotary } from '../src/notary.mjs';
import { verify, headMessage } from '../src/receipt.mjs';
import { testPq } from './lib/pq.mjs';
import { root } from '../src/merkle.mjs';
import { tempDir, writeKey, PROGRAM_ID, DOMAIN } from './lib/harness.mjs';

const fields = after => ({ provider_id: 1, endpoint_id: 1, model_requested: 'm', model_reported: 'm', request_commit: Buffer.alloc(32, 1), response_commit: Buffer.alloc(32, 2),
  usage_in: 1, usage_out: 1, provider_request_id_hash: Buffer.alloc(32, 3), tls_spki_hash: Buffer.alloc(32, 4), after_blockhash: Buffer.alloc(32, 5), after_slot: BigInt(after), t_start_ms: 1, t_end_ms: 2, tab: Buffer.alloc(32), flags: 2 });
function failWrites(n) {
  const orig = fs.write;
  let left = n;
  fs.write = function (...a) { if (left > 0) { left--; const cb = a[a.length - 1]; return process.nextTick(cb, Object.assign(Error('ENOSPC: no space left on device'), { code: 'ENOSPC' })); } return orig.apply(this, a); };
  return () => { fs.write = orig; };
}
async function setup() {
  const dir = tempDir('logfail');
  const notary = await loadNotary({ grade: 'B', keyFile: writeKey(dir).file, programId: PROGRAM_ID, domain: DOMAIN, pq: await testPq() });
  const alerts = [];
  return { dir, notary, alerts, log: new NotaryLog({ dir, notary, retryMs: 5, onAlert: a => alerts.push(a) }) };
}
const unhandled = [];
process.on('unhandledRejection', e => unhandled.push(String(e?.message || e)));

test('a transient ENOSPC is retried: the call is sealed, files stay consistent', async () => {
  const { dir, notary, log, alerts } = await setup();
  await log.append(fields(100), { issueSlot: 100 }).durable;
  const restore = failWrites(2);
  const b = log.append(fields(101), { issueSlot: 101 });
  await b.durable;
  restore();
  assert.ok(alerts.some(a => a.event === 'write_failed'));
  await log.close();
  const batch = loadBatch(path.join(dir, notary.pubB58, '0'));
  assert.equal(batch.leaves.length, 2);
  assert.equal(batch.head.size, 2);
  assert.equal(batch.head.root, root(batch.leaves).toString('hex'));
});

test('a persistent failure closes the batch short with a signed head; the next call opens seq + 1; nothing escapes', async () => {
  const { dir, notary, log, alerts } = await setup();
  const a = log.append(fields(200), { issueSlot: 200 });
  await a.durable;
  const restore = failWrites(1000);
  const b = log.append(fields(201), { issueSlot: 201 });
  const refused = await b.durable.then(() => false, () => true);
  restore();
  assert.ok(refused, 'the failed leaf is never confirmed (its promise is never handed out)');
  await log.settled();
  const h0 = JSON.parse(fs.readFileSync(path.join(dir, notary.pubB58, '0', 'head.json'), 'utf8'));
  assert.equal(h0.size, 1, 'head over the durable prefix only');
  assert.ok(verify(notary.pub, headMessage({ programId: notary.programId, domain: notary.domain, notary: notary.pub, seq: 0n, size: 1, root: Buffer.from(h0.root, 'hex'), firstAfterSlot: 200n, lastAfterSlot: 200n }), Buffer.from(h0.head_sig, 'hex')));
  assert.ok(alerts.some(x => x.event === 'batch_closed_short'));
  const c = log.append(fields(202), { issueSlot: 202 });
  await c.durable;
  assert.equal(c.seq, 1n);
  await log.close();
  assert.ok(fs.existsSync(path.join(dir, notary.pubB58, '1', 'head.json')));
  assert.deepEqual(unhandled, []);
  assert.equal(log.halted, null);
});

test('restart signs every headless seq (not only the last) and truncates torn tails', async () => {
  const { dir, notary } = await setup();
  const l1 = new NotaryLog({ dir, notary, retryMs: 5 });
  await l1.append(fields(300), { issueSlot: 300 }).durable;
  await l1.append(fields(301), { issueSlot: 301 }).durable;
  // simulate seq 0 left open (no head) while seq 1 exists with a head: a crash mid-close
  const s0 = path.join(dir, notary.pubB58, '0');
  fs.appendFileSync(path.join(s0, 'leaves.bin'), Buffer.alloc(7)); // torn tail
  const l2log = path.join(dir, notary.pubB58, '1');
  fs.mkdirSync(l2log);
  for (const f of ['leaves.bin', 'receipts.bin', 'promises.bin', 'issue.bin', 'ids.bin']) fs.copyFileSync(path.join(s0, f), path.join(l2log, f));
  fs.truncateSync(path.join(l2log, 'leaves.bin'), 64);
  fs.writeFileSync(path.join(l2log, 'head.json'), '{}');
  const l2 = new NotaryLog({ dir, notary, retryMs: 5 });
  await l2.settled();
  const h0 = JSON.parse(fs.readFileSync(path.join(s0, 'head.json'), 'utf8'));
  assert.equal(h0.size, 2);
  assert.equal(fs.statSync(path.join(s0, 'leaves.bin')).size, 64);
  assert.equal(l2.nextSeq, 2n);
});
