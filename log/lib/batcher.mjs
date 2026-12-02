/* The batcher: the only `post_batch` poster (BUILD interface 3). For each notary it reads Notary.next_seq, waits for that
   seq's head.json in the log store, runs the same checks a witness runs (it never posts a batch a witness would refuse),
   and posts it signed by the notary key. Seqs are contiguous on chain, so a batch that fails its checks blocks the notary:
   the batcher reports it loudly and does not skip (skipping would turn every later promise into a provable fault anyway).
   The epoch crank folds every finished epoch (permissionless; the crank's payer pays the Epoch rent, back at close). */
import fs from 'node:fs';
import path from 'node:path';
import { readBatch, checkBatch } from './batch.mjs';
import { b58, fromB58, hex } from './bytes.mjs';
import { headMsg } from './receipt.mjs';

export class Batcher {
  /**
   * @param o.chain Chain; o.store log store; o.notarySigner web3 Keypair of the notary (lab/Grade B); o.payer optional fee payer
   * @param o.statusFile where the status JSON goes; o.maxPerStep batches per step
   */
  constructor({ chain, store, notary = null, notarySigner = null, payer = null, statusFile = null, maxPerStep = 8, log = () => {} }) {
    Object.assign(this, { chain, store, notarySigner, payer, statusFile, maxPerStep, log });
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
    let seq = BigInt(n.next_seq);
    const programId = this.chain.program.toBytes();
    const params = (await this.chain.config())?.params;
    for (let k = 0; k < this.maxPerStep; k++, seq++) {
      const batch = await readBatch(this.store, this.notary, seq);
      if (!batch) break;
      // AP-26 spacing: a batch that is not full waits batch_slots after the notary's previous post (else TooSoon)
      if (params && seq > 0n && batch.head.size < Number(params.max_leaves)) {
        const nn = k === 0 ? n : await this.chain.notary(this.notary);
        const due = BigInt(nn.last_post_slot) + BigInt(params.batch_slots);
        const now = BigInt(await this.chain.slot());
        if (now < due) { this.setStatus({ waiting: { seq: seq.toString(), until_slot: due.toString() } }); break; }
      }
      const c = checkBatch({ programId, notary: this.notary, seq, batch, notaryInfo: { grade: n.grade }, maxLeaves: params?.max_leaves ?? 4096 });
      if (!c.ok) {
        this.setStatus({ blocked: { seq: seq.toString(), problems: c.problems.slice(0, 20) }, next_seq: seq.toString() });
        this.log(`batch ${seq} of ${this.notary} fails its checks: ${c.problems.slice(0, 3).map(p => p.code).join(', ')}`);
        break;
      }
      const ixs = this.chain.postBatchIxs({ payer: (this.payer || this.notarySigner).publicKey, notary: this.notary, head: batch.head, headMessage: headMsg(programId, fromB58(this.notary, 32), batch.head), batchLog: n.batch_log });
      const signers = [this.payer || this.notarySigner];
      if (this.chain.postBatchNeedsNotary && this.payer) signers.push(this.notarySigner);
      const sig = await this.chain.send(ixs, signers);
      posted.push({ seq: seq.toString(), size: batch.head.size, root: hex(batch.head.root), sig });
      this.log(`posted batch ${seq} (${batch.head.size} leaves) of ${this.notary}: ${sig}`);
      this.setStatus({ blocked: null, waiting: null });
    }
    this.status.posted = [...posted, ...this.status.posted].slice(0, 50);
    this.setStatus({ next_seq: seq.toString(), slot: await this.chain.slot().catch(() => null), last_error: null });
    return posted;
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
