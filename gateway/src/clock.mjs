// The time source (SPEC §6 "Time"). Every receipt carries `after_blockhash` / `after_slot`: a recent blockhash read from at least
// `minAgree` RPCs whose slots agree within `tolerance`. The receipt takes the blockhash of the RPC with the lowest slot (every RPC
// had seen it) and that slot. When no agreeing reading is fresher than `maxAgeMs`, sealing fails closed.
import { b58decode } from './b58.mjs';

export class ClockStale extends Error {}

export class Clock {
  constructor({ rpcs, minAgree = 2, tolerance = 2, maxAgeMs = 20_000, intervalMs = 2_000, fetchImpl = globalThis.fetch, onTick } = {}) {
    if (!rpcs?.length) throw Error('clock: no RPC urls');
    this.rpcs = rpcs;
    this.minAgree = Math.min(minAgree, rpcs.length);
    this.tolerance = tolerance;
    this.maxAgeMs = maxAgeMs;
    this.intervalMs = intervalMs;
    this.fetch = fetchImpl;
    this.onTick = onTick;
    this.last = null;
    this.lastError = null;
    this.timer = null;
  }

  async read(url) {
    const res = await this.fetch(url, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'getLatestBlockhash', params: [{ commitment: 'confirmed' }] }),
      signal: AbortSignal.timeout(5_000),
    });
    const j = await res.json();
    const v = j?.result?.value;
    const slot = j?.result?.context?.slot;
    if (!v?.blockhash || !Number.isSafeInteger(slot)) throw Error('clock: bad RPC answer');
    const hash = b58decode(v.blockhash);
    if (hash.length !== 32) throw Error('clock: bad blockhash');
    return { hash, slot: BigInt(slot) };
  }

  async poll() {
    const results = await Promise.allSettled(this.rpcs.map(u => this.read(u)));
    const ok = results.filter(r => r.status === 'fulfilled').map(r => r.value);
    if (ok.length < this.minAgree) { this.lastError = `only ${ok.length} of ${this.rpcs.length} RPCs answered`; return null; }
    ok.sort((a, b) => (a.slot < b.slot ? -1 : a.slot > b.slot ? 1 : 0));
    // the largest group of readings within `tolerance` slots of its lowest member
    let best = null;
    for (let i = 0; i < ok.length; i++) {
      let j = i;
      while (j + 1 < ok.length && ok[j + 1].slot - ok[i].slot <= BigInt(this.tolerance)) j++;
      if (!best || j - i + 1 > best.n) best = { i, n: j - i + 1 };
    }
    if (best.n < this.minAgree) { this.lastError = 'RPC slots disagree'; return null; }
    const pick = ok[best.i];
    this.last = { blockhash: pick.hash, slot: pick.slot, at: Date.now(), agree: best.n };
    this.lastError = null;
    this.onTick?.(this.last);
    return this.last;
  }

  start() {
    const loop = async () => {
      try { await this.poll(); } catch (e) { this.lastError = String(e.message || e); }
      this.timer = setTimeout(loop, this.intervalMs);
      this.timer.unref?.();
    };
    return this.poll().catch(e => { this.lastError = String(e.message || e); }).finally(() => {
      this.timer = setTimeout(loop, this.intervalMs);
      this.timer.unref?.();
    });
  }
  stop() { clearTimeout(this.timer); this.timer = null; }

  /** The reading a receipt uses now. Throws ClockStale (the call is refused, fail closed). */
  now() {
    if (!this.last || Date.now() - this.last.at > this.maxAgeMs) throw new ClockStale(`clock stale${this.lastError ? ': ' + this.lastError : ''}`);
    return this.last;
  }
  status() {
    return { slot: this.last ? String(this.last.slot) : null, age_ms: this.last ? Date.now() - this.last.at : null, agree: this.last?.agree ?? 0, error: this.lastError };
  }
}
