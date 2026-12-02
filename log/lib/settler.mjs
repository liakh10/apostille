/* The settler (audit2 A2-14): next to the batcher, it submits `settle` for the tabs this notary metered. Per tab it reads the gateway's
   signed cumulative meter (GET <gateway>/meter/:tab: counts + settle_msg + settle_sig), rebuilds the 154-byte settle message itself
   and checks the notary's signature (it never relays bytes it did not recompute), compares with the tab's on-chain meter for this
   notary, and settles when
     - the tab asked to close (Tab.close_at != 0): at once, so the final fees land before close_tab;
     - the unsettled paid calls reach `threshold` (the gateway refuses a tab above its own, higher, limit: CONTRACT §8);
     - `everySlots` (default params.day_slots) passed since the tab's last settle by this settler (or its opening).
   Any payer submits it (the Ed25519 instruction over the message right before settle). Tabs come from the indexer state. */
import fs from 'node:fs';
import path from 'node:path';
import { Chain, INSTRUCTIONS_SYSVAR } from './chain.mjs';
import { concat, enc, u64le, fromB58, fromHex, hex, equal, edVerify32 } from './bytes.mjs';

/** settle message (154 B) = "APOSTILLE-SETTLE-1" ‖ program_id ‖ tab ‖ u64 generation ‖ u64 paid ‖ u64 exempt ‖ u64 in ‖ u64 out ‖ meter_root */
export const settleMsg = ({ programId, tab, generation, paid, exempt, tokensIn, tokensOut, meterRoot }) =>
  concat(enc.encode('APOSTILLE-SETTLE-1'), programId, tab, u64le(generation), u64le(paid), u64le(exempt), u64le(tokensIn), u64le(tokensOut), meterRoot);

export class Settler {
  constructor({ chain, notary, gateway, payer, stateFile = null, threshold = 2000n, everySlots = null, log = () => {}, fetchImpl = fetch }) {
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
    const msg = settleMsg({ programId: this.chain.program.toBytes(), tab: fromB58(tab, 32), generation, ...args });
    const sig = fromHex(m.settle_sig, 64);
    if (m.settle_msg && !equal(fromHex(m.settle_msg), msg)) throw new Error('the gateway\'s settle message differs from the recomputed one');
    if (!edVerify32(fromB58(this.notary, 32), msg, sig)) throw new Error('the settle signature is not the notary\'s');
    const tag = Number(n.index) + 1;
    const on = (t.meters || []).find(x => Number(x.notary) === tag) || { paid: 0n, exempt: 0n, tokens_in: 0n, tokens_out: 0n };
    const unsettled = args.paid - BigInt(on.paid);
    const moves = unsettled > 0n || args.exempt > BigInt(on.exempt) || args.tokensIn > BigInt(on.tokens_in) || args.tokensOut > BigInt(on.tokens_out);
    if (!moves) return null;
    const every = this.everySlots ?? BigInt(params.day_slots);
    const last = BigInt(this.state.last[tab] ?? t.opened_slot);
    const why = BigInt(t.close_at) !== 0n ? 'closing' : unsettled >= this.threshold ? 'threshold' : slot >= last + every ? 'daily' : null;
    return why ? { why, args, msg, sig, unsettled } : { wait: { unsettled: unsettled.toString(), next_daily_slot: (last + every).toString() } };
  }

  /** settles every due tab among `tabs` (base58 addresses); returns [{tab, why, sig}] */
  async step(tabs) {
    const n = await this.chain.notary(this.notary);
    if (!n || (n.status !== 1 && n.status !== 2)) return [];
    const params = (await this.chain.config()).params;
    const slot = BigInt(await this.chain.slot());
    const out = [];
    for (const tab of tabs) {
      let p;
      try { p = await this.plan(tab, n, params, slot); } catch (e) { this.log(`settle ${tab}: ${e.message}`); continue; }
      if (!p || p.skip || p.wait) continue;
      const ch = this.chain;
      const ix = ch.ix('settle', { paid_calls: p.args.paid, exempt_calls: p.args.exempt, tokens_in: p.args.tokensIn, tokens_out: p.args.tokensOut, meter_root: p.args.meterRoot },
        { config: ch.configPda, notary: ch.notaryPda(this.notary), tab: fromB58(tab, 32), witness_pool: ch.poolPda(1), fidelity: ch.poolPda(2), treasury: ch.poolPda(3), instructions: INSTRUCTIONS_SYSVAR });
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
