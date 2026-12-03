/* The batcher: the only `post_batch` poster (BUILD interface 3). For each notary it reads Notary.next_seq, waits for that
   seq's head.json in the log store, runs the same checks a witness runs (it never posts a batch a witness would refuse),
   and posts it signed by the notary key. Seqs are contiguous on chain, so a batch that fails its checks blocks the notary:
   the batcher reports it loudly and does not skip (skipping would turn every later promise into a provable fault anyway).
   The epoch crank folds every finished epoch (permissionless; the crank's payer pays the Epoch rent, back at close). */
import fs from 'node:fs';
import path from 'node:path';
import { readBatch, checkBatch } from './batch.mjs';
import { b58, fromB58, hex, readU64 } from './bytes.mjs';
import { batchPath } from './store.mjs';
import { headMsg } from './receipt.mjs';

export class Batcher {
  /**
   * @param o.chain Chain; o.store log store; o.notarySigner web3 Keypair of the notary (lab/Grade B); o.payer optional fee payer
   * @param o.statusFile where the status JSON goes; o.maxPerStep batches per step
   */
  constructor({ chain, store, notary = null, notarySigner = null, payer = null, statusFile = null, maxPerStep = 8, alertLag = 300n, log = () => {} }) {
    Object.assign(this, { chain, store, notarySigner, payer, statusFile, maxPerStep, log });
    this.alertLag = BigInt(alertLag);
    this.notary = notary || notarySigner.publicKey.toBase58();
    if (!payer && !notarySigner) throw new Error('a payer or the notary key is needed');
    if (chain.postBatchNeedsNotary && !notarySigner) throw new Error('this program build has post_batch signed by the notary: pass the notary key');
    this.status = { notary: this.notary, next_seq: null, posted: [], blocked: null, last_error: null, slot: null };
  }

  async step() {
    const n = await this.chain.notary(this.notary);
    if (!n) { this.setStatus({ last_error: 'the notary account does not exist' }); return []; }
    if (n.status === 0) {
      // proposed: activate once the notice ran out (Grade A also needs the vouch quorum; the program says when it is short)
      const slot = BigInt(await this.chain.slot());
      if (slot < BigInt(n.activate_after_slot)) { this.setStatus({ waiting: { activate_after_slot: n.activate_after_slot.toString() } }); return []; }
      try {
        const sig = await this.chain.send([this.chain.activateNotaryIx({ notary: this.notary, measurement: n.measurement })], [this.payer || this.notarySigner]);
        this.log(`activated notary ${this.notary}: ${sig}`);
        this.setStatus({ activated: sig, waiting: null });
      } catch (e) { this.setStatus({ last_error: `activate_notary: ${e.code || e.message}` }); return []; }
      return this.step();
    }
    if (n.status !== 1) { this.setStatus({ last_error: `notary status ${n.status} (1 = active)` }); return []; }
    const posted = [];
    this.status.waiting = null;
    let seq = BigInt(n.next_seq);
    const programId = this.chain.program.toBytes();
    const domain = await this.chain.domain();
    const params = (await this.chain.config())?.params;
    for (let k = 0; k < this.maxPerStep; k++, seq++) {
      const batch = await readBatch(this.store, this.notary, seq);
      if (!batch) break;
      // A2-18 (program): a batch with no witness budget and not full is refused sooner than min(batch_slots, max_merge_slots) / 2
      // after the previous such batch (FZ-18: a full batch never waits; A2-11: the wait stays inside the notary's merge window)
      const due = await this.freeBatchDue(k === 0 ? n : await this.chain.notary(this.notary), seq, params, batch.head.size);
      if (due !== null) { this.setStatus({ waiting: { seq: seq.toString(), until_slot: due.toString(), reason: 'no witness budget: one such batch per min(batch_slots, max_merge_slots) / 2' } }); break; }
      const c = checkBatch({ programId, domain, notary: this.notary, seq, batch, notaryInfo: { grade: n.grade }, maxLeaves: params?.max_leaves ?? 4096 });
      if (!c.ok) {
        this.setStatus({ blocked: { seq: seq.toString(), problems: c.problems.slice(0, 20) }, next_seq: seq.toString() });
        this.log(`batch ${seq} of ${this.notary} fails its checks: ${c.problems.slice(0, 3).map(p => p.code).join(', ')}`);
        break;
      }
      const ixs = this.chain.postBatchIxs({ payer: (this.payer || this.notarySigner).publicKey, notary: this.notary, head: batch.head, headMessage: headMsg(programId, domain, fromB58(this.notary, 32), batch.head), batchLog: n.batch_log });
      const signers = [this.payer || this.notarySigner];
      if (this.chain.postBatchNeedsNotary && this.payer) signers.push(this.notarySigner);
      let sig;
      try { sig = await this.chain.send(ixs, signers); } catch (e) {
        if (/FreeBatchTooSoon/.test(`${e.code} ${e.message}`)) { this.setStatus({ waiting: { seq: seq.toString(), until_slot: (BigInt(await this.chain.slot()) + 1n).toString(), reason: 'FreeBatchTooSoon' } }); break; }
        throw e;
      }
      posted.push({ seq: seq.toString(), size: batch.head.size, root: hex(batch.head.root), sig });
      this.log(`posted batch ${seq} (${batch.head.size} leaves) of ${this.notary}: ${sig}`);
      this.setStatus({ blocked: null, waiting: null });
    }
    this.status.posted = [...posted, ...this.status.posted].slice(0, 50);
    const slot = await this.chain.slot().catch(() => null);
    this.setStatus({ next_seq: seq.toString(), slot, last_error: null, lag: await this.lag(seq, slot, n) });
    return posted;
  }

  /** null when batch `seq` may post now; else the first slot it may (it would carry no witness budget and the previous free batch is
   *  too recent). The budget is the notary's accrual plus what the reused cosign entry's batch left unearned (program post_batch). */
  async freeBatchDue(n, seq, params, size = 0) {
    if (!params || n.last_free_post_slot === undefined || BigInt(n.witness_accrued ?? 0) > 0n || BigInt(n.last_free_post_slot) === 0n) return null;
    if (size === Number(params.max_leaves)) return null;
    const bs = BigInt(params.batch_slots), mm = BigInt(n.max_merge_slots ?? params.batch_slots);
    const due = BigInt(n.last_free_post_slot) + (bs < mm ? bs : mm) / 2n;
    if (BigInt(await this.chain.slot()) >= due) return null;
    const ring = await this.chain.batchLog(n.batch_log);
    const prev = ring?.cosignSlot(seq);
    if (prev && prev.budget > 0n) {
      const k = BigInt(Math.max(1, Number(params.cosign_k)));
      const earned = BigInt(Math.min(prev.earned, Number(params.cosign_k)));
      if (prev.budget - (prev.budget / k) * earned > 0n) return null;
    }
    return due;
  }

  /** A2-01: slots since the oldest promise of the first unposted batch (open or closed); ALERT above alertLag, deadline margin */
  async lag(seq, slot, n) {
    if (slot === null) return null;
    const iss = await this.store.get(batchPath(this.notary, seq, 'issue.bin')).catch(() => null);
    if (!iss || iss.length < 8) { this.alerted = false; return { seq: seq.toString(), slots: 0, alert: false }; }
    let min = null;
    for (let o = 0; o + 8 <= iss.length; o += 8) { const v = readU64(iss, o); if (min === null || v < min) min = v; }
    const lag = BigInt(slot) - min;
    const margin = min + BigInt(n.max_merge_slots) - BigInt(slot);
    const alert = lag > this.alertLag;
    if (alert && !this.alerted) this.log(`ALERT batch ${seq} of ${this.notary}: oldest promise ${lag} slots old, ${margin} slots before prove_late`);
    this.alerted = alert;
    return { seq: seq.toString(), oldest_issue_slot: min.toString(), slots: Number(lag), deadline_margin: Number(margin), alert };
  }

  /** steps every intervalMs; while a free batch waits for its slot (A2-18) it polls the slot and posts in the first one allowed */
  async run({ intervalMs = 1000, pollMs = 150, stop = () => false, after = async () => {} } = {}) {
    while (!stop()) {
      try { await this.step(); await after(); } catch (e) { this.setStatus({ last_error: `${e.code || ''} ${e.message}` }); this.log(`step failed: ${e.code || ''} ${e.message}`); }
      const w = this.status.waiting?.until_slot;
      if (w) { const t = Date.now(); while (!stop() && Date.now() - t < 60000 && BigInt(await this.chain.slot().catch(() => 0)) < BigInt(w)) await new Promise(r => setTimeout(r, pollMs)); continue; }
      for (let t = 0; t < intervalMs && !stop(); t += 100) await new Promise(r => setTimeout(r, 100));
    }
  }


  setStatus(patch) {
    Object.assign(this.status, patch);
    if (!this.statusFile) return;
    fs.mkdirSync(path.dirname(this.statusFile), { recursive: true });
    const tmp = this.statusFile + '.tmp';
    fs.writeFileSync(tmp, JSON.stringify(this.status, (k, v) => (typeof v === 'bigint' ? v.toString() : v), 1));
    fs.renameSync(tmp, this.statusFile);
  }
}

export class EpochCrank {
  constructor({ chain, payer, log = () => {} }) { Object.assign(this, { chain, payer, log }); }

  /** folds every epoch of this notary that is ready; returns [{n, sig}] */
  async step(notaryKey) {
    const out = [];
    for (let k = 0; k < 4; k++) {
      const n = await this.chain.notary(notaryKey);
      if (!n) break;
      const E = BigInt(n.epoch_batches), folded = BigInt(n.epochs_folded), next = BigInt(n.next_seq);
      if (E === 0n || next < (folded + 1n) * E) break;
      const cfg = await this.chain.config();
      const log = await this.chain.batchLog(n.batch_log);
      const last = log?.entry((folded + 1n) * E - 1n);
      if (!last) { this.log(`epoch ${folded} of ${notaryKey}: its last batch left the ring before folding`); break; }
      const slot = BigInt(await this.chain.slot());
      if (slot <= last.posted_slot + BigInt(cfg.params.cosign_window)) break;
      const sig = await this.chain.send([this.chain.foldEpochIx({ payer: this.payer.publicKey, notary: notaryKey, n: folded, batchLog: n.batch_log })], [this.payer], { cu: 1_400_000 });
      out.push({ n: folded.toString(), sig });
      this.log(`folded epoch ${folded} of ${notaryKey}: ${sig}`);
    }
    return out;
  }
}
export { b58, fromB58 };
