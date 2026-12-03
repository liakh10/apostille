/* the settler's decisions (plan): reserve offers, the four settle triggers, forged messages */
import test from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { Settler } from '../lib/settler.mjs';
import { settleMsg, reserveMsg } from '../lib/receipt.mjs';
import { hex, b58 } from '../lib/bytes.mjs';
import { newKey } from './helpers.mjs';

const PROGRAM = randomBytes(32), DOMAIN = randomBytes(32), TAB = randomBytes(32), FEE = 50_000n;
const key = newKey();
function setup({ meter, tab, threshold = 250n }) {
  const chain = { program: { toBytes: () => PROGRAM }, async domain() { return DOMAIN; }, async decoded() { return tab; } };
  const view = () => {
    const a = { programId: PROGRAM, domain: DOMAIN, tab: TAB, generation: 7n, paid: meter.paid, exempt: meter.exempt ?? 0n, tokensIn: 0n, tokensOut: 0n, meterRoot: new Uint8Array(32) };
    const j = { notary: key.address, generation: '7', paid_calls: String(a.paid), exempt_calls: String(a.exempt), tokens_in: '0', tokens_out: '0', meter_root: '00'.repeat(32), settle_sig: hex((meter.forge ? newKey() : key).sign(settleMsg(a))) };
    if (meter.reserved !== undefined) { const m = reserveMsg({ programId: PROGRAM, domain: DOMAIN, tab: TAB, generation: 7n, reserved: meter.reserved }); j.reserve = { reserved: String(meter.reserved), reserve_sig: hex((meter.forgeReserve ? newKey() : key).sign(m)) }; }
    return j;
  };
  const s = new Settler({ chain, notary: key.address, gateway: 'http://gw', payer: null, threshold, fetchImpl: async () => ({ ok: true, json: async () => view() }) });
  return s;
}
const T = o => ({ opened_slot: 7n, close_at: 0n, fee: FEE, owner: 'o', meters: [{ notary: 1, paid: 0n, exempt: 0n, tokens_in: 0n, tokens_out: 0n, reserved: 0n, charged: 0n, ...o.meter }], ...o.tab });
const N = { index: 0 }, P = { day_slots: 1000n, fee_per_call: FEE };
const plan = (s, slot = 100n) => s.plan(b58(TAB), N, P, slot);

test('settler plan: reserve offers and settle triggers', async () => {
  // a reservation ahead of the chain is submitted even when nothing is due
  let p = await plan(setup({ meter: { paid: 0n, reserved: 200n * FEE }, tab: T({}) }));
  assert.equal(p.reserve.reserved, 200n * FEE); assert.equal(p.why, undefined);
  // not ahead of the chain, or the tab is closing: no reserve
  assert.equal(await plan(setup({ meter: { paid: 0n, reserved: 200n * FEE }, tab: T({ meter: { reserved: 200n * FEE } }) })), null);
  p = await plan(setup({ meter: { paid: 3n, reserved: 300n * FEE }, tab: T({ meter: { reserved: 200n * FEE }, tab: { close_at: 9n } }) }));
  assert.equal(p.reserve, null); assert.equal(p.why, 'closing');
  // threshold (default 250), reservation three quarters used, daily, and nothing
  assert.equal((await plan(setup({ meter: { paid: 250n }, tab: T({ meter: { reserved: 500n * FEE } }) }))).why, 'threshold');
  assert.equal((await plan(setup({ meter: { paid: 30n }, tab: T({ meter: { reserved: 40n * FEE } }) }))).why, 'reservation');
  assert.equal((await plan(setup({ meter: { paid: 29n }, tab: T({ meter: { reserved: 40n * FEE } }) }))).why, undefined);
  assert.equal((await plan(setup({ meter: { paid: 29n }, tab: T({ meter: { reserved: 40n * FEE } }) }), 1007n)).why, 'daily');
  assert.equal((await plan(setup({ meter: { paid: 130n }, tab: T({ meter: { paid: 100n, reserved: 140n * FEE, charged: 100n * FEE } }) }))).why, 'reservation', 'unspent 40, 30 unsettled');
  // exempt calls ask for the Holder
  p = await plan(setup({ meter: { paid: 250n, exempt: 2n }, tab: T({ meter: { reserved: 500n * FEE } }) }));
  assert.equal(p.exempt, true); assert.equal(p.owner, 'o');
  // another generation, forged settle or reserve signatures
  assert.match((await plan(setup({ meter: { paid: 1n }, tab: T({ tab: { opened_slot: 8n } }) }))).skip, /generation/);
  await assert.rejects(plan(setup({ meter: { paid: 1n, forge: true }, tab: T({}) })), /settle signature/);
  await assert.rejects(plan(setup({ meter: { paid: 1n, reserved: 5n * FEE, forgeReserve: true }, tab: T({}) })), /reserve signature/);
});
