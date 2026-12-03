/* The settler (audit2 A2-14): next to the batcher, it submits `settle` for the tabs this notary metered. Per tab it reads the gateway's
   signed cumulative meter (GET <gateway>/meter/:tab: counts + settle_msg + settle_sig), rebuilds the 186-byte settle message itself
   and checks the notary's signature (it never relays bytes it did not recompute), compares with the tab's on-chain meter for this
   notary, and settles when
     - the tab asked to close (Tab.close_at != 0): at once, so the final fees land before close_tab;
     - the unsettled paid calls reach `threshold` (default 250), or take three quarters of the notary's unspent reservation (the
       program lets a notary hold at most 500 calls' worth unspent, FZ-17: settling frees room for the next reservation);
     - `everySlots` (default params.day_slots) passed since the tab's last settle by this settler (or its opening).
   Before any settle (A2-04/A2-16) it submits the notary's signed cumulative reservation when /meter carries one ahead of the chain
   (`reserve: {reserved, reserve_msg, reserve_sig}`, the gateway's offer): a settle moves at most the notary's unspent reservation.
   Any payer submits it (the Ed25519 instruction over the message right before settle). Tabs come from the indexer state. */
import fs from 'node:fs';
import path from 'node:path';
import { Chain, INSTRUCTIONS_SYSVAR } from './chain.mjs';
import { fromB58, fromHex, hex, equal, edVerify32 } from './bytes.mjs';
import { settleMsg, reserveMsg } from './receipt.mjs';

export { settleMsg };

export class Settler {
  constructor({ chain, notary, gateway, payer, stateFile = null, threshold = 250n, everySlots = null, log = () => {}, fetchImpl = fetch }) {
    Object.assign(this, { chain, notary, gateway: gateway.replace(/\/+$/, ''), payer, stateFile, log, fetch: fetchImpl });
    this.threshold = BigInt(threshold);
    this.everySlots = everySlots === null ? null : BigInt(everySlots);
    try { this.state = JSON.parse(fs.readFileSync(stateFile, 'utf8')); } catch { this.state = { last: {}, settled: [] }; }
  }
  save() {
    if (!this.stateFile) return;
    fs.mkdirSync(path.dirname(this.stateFile), { recursive: true });
    fs.writeFileSync(this.stateFile + '.tmp', JSON.stringify(this.state, null, 1));
    fs.renameSync(this.stateFile + '.tmp', this.stateFile);
  }

  async meter(tab) {
    const r = await this.fetch(`${this.gateway}/meter/${tab}`, { signal: AbortSignal.timeout(10000) });
    if (!r.ok) throw new Error(`gateway /meter ${r.status}`);
    return r.json();
  }

  /** what is due for one tab: null (nothing) or {why, args, msg, sig} */
  async plan(tab, n, params, slot) {
    const t = await this.chain.decoded('Tab', fromB58(tab, 32));
    if (!t) return null;
    const m = await this.meter(tab);
    if (m.notary && m.notary !== this.notary) throw new Error(`the gateway meters for ${m.notary}, not ${this.notary}`);
    const generation = BigInt(m.generation);
    if (generation !== BigInt(t.opened_slot)) return { skip: `meter generation ${generation} is not the tab's (${t.opened_slot})` };
    const args = { paid: BigInt(m.paid_calls), exempt: BigInt(m.exempt_calls), tokensIn: BigInt(m.tokens_in), tokensOut: BigInt(m.tokens_out), meterRoot: fromHex(m.meter_root, 32) };
    const msg = settleMsg({ programId: this.chain.program.toBytes(), domain: await this.chain.domain(), tab: fromB58(tab, 32), generation, ...args });
    const sig = fromHex(m.settle_sig, 64);
    if (m.settle_msg && !equal(fromHex(m.settle_msg), msg)) throw new Error('the gateway\'s settle message differs from the recomputed one');
    if (!edVerify32(fromB58(this.notary, 32), msg, sig)) throw new Error('the settle signature is not the notary\'s');
    const tag = Number(n.index) + 1;
    const on = (t.meters || []).find(x => Number(x.notary) === tag) || { paid: 0n, exempt: 0n, tokens_in: 0n, tokens_out: 0n, reserved: 0n, charged: 0n };
    // A2-04/A2-16: the notary's signed cumulative reservation, when it is ahead of the chain (sent at once: the gateway admits paid
    // calls only up to its unspent reservation, and settle moves at most that)
    let reserve = null;
    const rv = m.reserve; // the gateway's offer: {reserved (cumulative lamports), reserve_msg, reserve_sig, ...} or null
    if (rv && rv.reserve_sig && BigInt(rv.reserved) > BigInt(on.reserved ?? 0) && BigInt(t.close_at) === 0n) {
      const rmsg = reserveMsg({ programId: this.chain.program.toBytes(), domain: await this.chain.domain(), tab: fromB58(tab, 32), generation, reserved: BigInt(rv.reserved) });
      const rsig = fromHex(rv.reserve_sig, 64);
      if (rv.reserve_msg && !equal(fromHex(rv.reserve_msg), rmsg)) throw new Error('the gateway\'s reserve message differs from the recomputed one');
      if (!edVerify32(fromB58(this.notary, 32), rmsg, rsig)) throw new Error('the reserve signature is not the notary\'s');
      reserve = { reserved: BigInt(rv.reserved), msg: rmsg, sig: rsig };
    }
    const unsettled = args.paid - BigInt(on.paid);
    const moves = unsettled > 0n || args.exempt > BigInt(on.exempt) || args.tokensIn > BigInt(on.tokens_in) || args.tokensOut > BigInt(on.tokens_out);
    if (!moves) return reserve ? { reserve } : null;
    const every = this.everySlots ?? BigInt(params.day_slots);
    const last = BigInt(this.state.last[tab] ?? t.opened_slot);
    // FZ-17: a notary holds at most 500 calls' worth unspent, and the gateway admits calls only inside it: once three quarters of the
    // unspent reservation are taken by unsettled calls, settle, so the gateway can reserve again before it has to refuse
    const fee = BigInt(t.fee) < BigInt(params.fee_per_call) ? BigInt(t.fee) : BigInt(params.fee_per_call);
    const unspent = BigInt(on.reserved ?? 0) - BigInt(on.charged ?? 0);
    const tight = unsettled > 0n && unspent > 0n && (unspent - unsettled * fee) * 4n <= unspent;
    const why = BigInt(t.close_at) !== 0n ? 'closing' : unsettled >= this.threshold ? 'threshold' : tight ? 'reservation' : slot >= last + every ? 'daily' : null;
    const exempt = args.exempt > BigInt(on.exempt);
    return why ? { why, args, msg, sig, unsettled, exempt, owner: t.owner, reserve } : { reserve, wait: { unsettled: unsettled.toString(), next_daily_slot: (last + every).toString() } };
  }

  /** A2-16 crank: frees the meter slots that faulted notaries (at once) and retired ones (after retire_settle_slots) still hold on
   *  `tabs`, so the tab's owner can use another notary. `notaries` = [{pubkey, index}] (the indexer's list). Returns [{tab, notary, sig}] */
  async freeMeters(tabs, notaries) {
    const params = (await this.chain.config()).params;
    const slot = BigInt(await this.chain.slot());
    const byTag = new Map(notaries.filter(x => x.index !== null && x.index !== undefined).map(x => [Number(x.index) + 1, x.pubkey]));
    const status = new Map();
    const out = [];
    for (const tab of tabs) {
      const t = await this.chain.decoded('Tab', fromB58(tab, 32)).catch(() => null);
      if (!t) continue;
      for (const m of t.meters || []) {
        const key = byTag.get(Number(m.notary));
        if (!key) continue;
        if (!status.has(key)) status.set(key, await this.chain.notary(key));
        const n = status.get(key);
        const free = n && (n.status === 3 || (n.status === 2 && slot > BigInt(n.retired_slot) + BigInt(params.retire_settle_slots)));
        if (!free) continue;
        try {
          const sig = await this.chain.send([this.chain.freeMeterIx({ notary: key, tab: fromB58(tab, 32) })], [this.payer]);
          out.push({ tab, notary: key, sig });
          this.log(`freed the meter slot of ${key} on ${tab}: ${sig}`);
        } catch (e) { this.log(`free_meter ${tab}/${key}: ${e.code || e.message}`); }
      }
    }
    return out;
  }

  /** settles every due tab among `tabs` (base58 addresses); returns [{tab, why, sig}] */
  async step(tabs) {
    const n = await this.chain.notary(this.notary);
    if (!n || (n.status !== 1 && n.status !== 2)) return [];
    const params = (await this.chain.config()).params;
    const slot = BigInt(await this.chain.slot());
    const out = [];
    this.reservedNow = [];
    for (const tab of tabs) {
      let p;
      try { p = await this.plan(tab, n, params, slot); } catch (e) { this.log(`settle ${tab}: ${e.message}`); continue; }
      if (!p || p.skip) continue;
      const ch = this.chain;
      if (p.reserve) {
        try {
          const rs = await ch.send(ch.reserveIxs({ notary: this.notary, tab: fromB58(tab, 32), reserved: p.reserve.reserved, msg: p.reserve.msg, sig: p.reserve.sig }), [this.payer]);
          this.state.reserved = [{ tab, reserved: p.reserve.reserved.toString(), sig: rs, slot: slot.toString() }, ...(this.state.reserved || [])].slice(0, 200);
          this.reservedNow.push({ tab, reserved: p.reserve.reserved.toString(), sig: rs });
          this.log(`reserved ${p.reserve.reserved} lamports of ${tab} for ${this.notary}: ${rs}`);
        } catch (e) { this.log(`reserve ${tab} failed: ${e.code || e.message}`); }
      }
      if (!p.why) continue;
      const ix = ch.ix('settle', { paid_calls: p.args.paid, exempt_calls: p.args.exempt, tokens_in: p.args.tokensIn, tokens_out: p.args.tokensOut, meter_root: p.args.meterRoot },
        { config: ch.configPda, notary: ch.notaryPda(this.notary), tab: fromB58(tab, 32), witness_pool: ch.poolPda(1), fidelity: ch.poolPda(2), treasury: ch.poolPda(3), instructions: INSTRUCTIONS_SYSVAR });
      // A2-17: exempt calls count only with the owner's Holder record as remaining account 0 (writable); without it they are dropped
      if (p.exempt) ix.keys.push({ pubkey: ch.holderPda(p.owner), isSigner: false, isWritable: true });
      try {
        const sig = await ch.send([Chain.ed25519(fromB58(this.notary, 32), p.msg, p.sig), ix], [this.payer]);
        this.state.last[tab] = slot.toString();
        this.state.settled = [{ tab, why: p.why, unsettled: p.unsettled.toString(), sig, slot: slot.toString() }, ...this.state.settled].slice(0, 200);
        out.push({ tab, why: p.why, unsettled: p.unsettled.toString(), sig });
        this.log(`settled ${tab} (${p.why}, ${p.unsettled} paid calls): ${sig}`);
      } catch (e) { this.log(`settle ${tab} failed: ${e.code || e.message}`); }
    }
    this.save();
    return out;
  }
}
export { hex };
