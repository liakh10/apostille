/* A2-01 batcher half: posts at the due slot, TooSoon is a retry (never a block), lag ALERT above the limit */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { randomBytes } from 'node:crypto';
import { DirStore } from '../lib/store.mjs';
import { SimNotary } from '../lib/sim.mjs';
import { Batcher } from '../lib/batcher.mjs';
import { newKey } from './helpers.mjs';

const DOMAIN = randomBytes(32);
function fakeChain(PROGRAM, { batchSlots = 10n, tooSoonOnce = false } = {}) {
  const st = { slot: 1000n, next: 0n, last: 0n, posted: [], tooSoon: tooSoonOnce };
  return {
    st, program: { toBytes: () => PROGRAM }, postBatchNeedsNotary: false, async domain() { return DOMAIN; },
    async notary() { return { status: 1, next_seq: st.next, last_post_slot: st.last, batch_log: 'log', grade: 0, max_merge_slots: 600n }; },
    async config() { return { params: { batch_slots: batchSlots, max_leaves: 4096 } }; },
    async slot() { return st.slot; },
    postBatchIxs({ head }) { return [{ head }]; },
    async send(ixs) {
      if (st.tooSoon) { st.tooSoon = false; throw Object.assign(new Error('TooSoon: landed early'), { code: 'TooSoon' }); }
      st.posted.push({ seq: ixs[0].head.seq, slot: st.slot }); st.next++; st.last = st.slot; return 'sig';
    },
  };
}

test('batcher: posts every closed batch at once (no on-chain spacing, A2-01), ALERT on old promises', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'apostille-batcher-'));
  const store = new DirStore(dir);
  const PROGRAM = randomBytes(32), key = newKey();
  const sim = new SimNotary({ store, programId: PROGRAM, domain: DOMAIN, key });
  for (let s = 0n; s < 3n; s++) await sim.writeBatch(s, 3, { afterSlot: 990n });
  const chain = fakeChain(PROGRAM);
  const logs = [];
  const b = new Batcher({ chain, store, notary: key.address, payer: { publicKey: { toBase58: () => 'payer' } }, alertLag: 300n, log: m => logs.push(m) });
  assert.equal((await b.step()).length, 3, 'all closed batches in one step');
  assert.equal(b.status.lag.alert, false);
  // a batch from another cluster's domain is refused (A2-09)
  const other = new SimNotary({ store, programId: PROGRAM, domain: randomBytes(32), key });
  await other.writeBatch(3n, 2, { afterSlot: 1000n });
  chain.st.slot = 1100n;
  assert.equal((await b.step()).length, 0);
  assert.ok(b.status.blocked.problems.some(p => p.code === 'HEAD_SIG'));
  // a batch whose oldest promise is 400 slots old raises the alert once
  chain.st.slot = 1401n;
  await b.step();
  assert.equal(b.status.lag.alert, true); assert.ok(b.status.lag.slots > 300); assert.equal(b.status.lag.deadline_margin, 1001 + 600 - 1401);
  await b.step();
  assert.equal(logs.filter(l => l.startsWith('ALERT')).length, 1, 'one alert per episode');
});

test('batcher: a batch with no witness budget waits batch_slots / 2 after the previous one (program A2-18); leftovers or accrual post at once', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'apostille-batcher-'));
  const store = new DirStore(dir);
  const PROGRAM = randomBytes(32), key = newKey();
  const sim = new SimNotary({ store, programId: PROGRAM, domain: DOMAIN, key });
  for (let s = 0n; s < 3n; s++) await sim.writeBatch(s, 2, { afterSlot: 990n });
  const chain = fakeChain(PROGRAM, { batchSlots: 10n });
  let accrued = 0n, lastFree = 1000n, leftover = { budget: 0n, earned: 0 };
  const base = chain.notary.bind(chain);
  chain.notary = async () => ({ ...(await base()), witness_accrued: accrued, last_free_post_slot: lastFree });
  chain.config = async () => ({ params: { batch_slots: 10n, max_leaves: 4096, cosign_k: 7 } });
  chain.batchLog = async () => ({ cosignSlot: () => leftover });
  const b = new Batcher({ chain, store, notary: key.address, payer: { publicKey: { toBase58: () => 'payer' } } });
  chain.st.slot = 1002n;
  assert.equal((await b.step()).length, 0);
  assert.equal(b.status.waiting.until_slot, '1005'); assert.equal(b.status.blocked, null);
  leftover = { budget: 700n, earned: 7 }; // fully earned: still nothing to pay
  assert.equal((await b.step()).length, 0);
  leftover = { budget: 700n, earned: 3 }; // 400 unearned comes back: the batch has a budget
  assert.equal((await b.step()).length, 3, 'the reused entry returns budget: no wait');
  for (let q = 3n; q < 5n; q++) await sim.writeBatch(q, 2, { afterSlot: 990n });
  leftover = { budget: 0n, earned: 0 }; lastFree = 1002n;
  chain.st.slot = 1006n;
  assert.equal((await b.step()).length, 0);
  assert.equal(b.status.waiting.until_slot, '1007');
  chain.st.slot = 1007n;
  assert.equal((await b.step()).length, 2);
  assert.equal(b.status.waiting, null);
  accrued = 5n; lastFree = 1007n; chain.st.slot = 1008n;
  await sim.writeBatch(5n, 2, { afterSlot: 990n });
  assert.equal((await b.step()).length, 1, 'an accrued witness share: no wait');
  // A2-11: the wait is half of min(batch_slots, max_merge_slots); FZ-18: a full batch never waits
  accrued = 0n; lastFree = 1008n; chain.st.slot = 1009n;
  let merge = 6n;
  chain.notary = async () => ({ ...(await base()), witness_accrued: accrued, last_free_post_slot: lastFree, max_merge_slots: merge });
  await sim.writeBatch(6n, 2, { afterSlot: 990n });
  assert.equal((await b.step()).length, 0);
  assert.equal(b.status.waiting.until_slot, '1011', 'min(10, 6) / 2 = 3 slots after 1008');
  chain.config = async () => ({ params: { batch_slots: 10n, max_leaves: 2, cosign_k: 7 } });
  assert.equal((await b.step()).length, 1, 'a full batch posts at once');
});
