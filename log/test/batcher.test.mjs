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

function fakeChain(PROGRAM, { batchSlots = 10n, tooSoonOnce = false } = {}) {
  const st = { slot: 1000n, next: 0n, last: 0n, posted: [], tooSoon: tooSoonOnce };
  return {
    st, program: { toBytes: () => PROGRAM }, postBatchNeedsNotary: false,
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

test('batcher: waits exactly for the due slot, then posts; a TooSoon is retried; ALERT on old promises', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'apostille-batcher-'));
  const store = new DirStore(dir);
  const PROGRAM = randomBytes(32), key = newKey();
  const sim = new SimNotary({ store, programId: PROGRAM, key });
  for (let s = 0n; s < 3n; s++) await sim.writeBatch(s, 3, { afterSlot: 990n });
  const chain = fakeChain(PROGRAM, { tooSoonOnce: false });
  const logs = [];
  const b = new Batcher({ chain, store, notary: key.address, payer: { publicKey: { toBase58: () => 'payer' } }, alertLag: 300n, log: m => logs.push(m) });
  assert.equal((await b.step()).length, 1, 'seq 0 needs no spacing');
  assert.equal(b.status.waiting.until_slot, '1010');
  chain.st.slot = 1009n; assert.equal((await b.step()).length, 0);
  chain.st.slot = 1010n; assert.equal((await b.step()).length, 1, 'posted in the due slot');
  // TooSoon (the transaction landed before the rule allowed it) is a wait for the next slot, never a block
  chain.st.slot = 1020n; chain.st.tooSoon = true;
  assert.equal((await b.step()).length, 0);
  assert.equal(b.status.waiting.too_soon, true); assert.equal(b.status.blocked, null);
  chain.st.slot = 1021n; assert.equal((await b.step()).length, 1);
  // a batch whose oldest promise is 400 slots old raises the alert once
  await sim.writeBatch(3n, 2, { afterSlot: 1000n, writeHead: false });
  chain.st.slot = 1401n;
  await b.step();
  assert.equal(b.status.lag.alert, true); assert.ok(b.status.lag.slots > 300); assert.equal(b.status.lag.deadline_margin, 1001 + 600 - 1401);
  await b.step();
  assert.equal(logs.filter(l => l.startsWith('ALERT')).length, 1, 'one alert per episode');
});
