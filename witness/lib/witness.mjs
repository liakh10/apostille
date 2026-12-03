/* The witness (CONTRACT §7). Per step: follow the program's events (its own indexer, no account scans), check every
   Grade A notary's attestation once (CONTRACT §5) and vouch for it, then for every posted batch still inside its cosign
   window: fetch the batch from the log store, run checks C1–C6 against the on-chain ring entry, and cosign with the sample
   receipt the root and this witness's key select, plus its RFC 9162 path. A batch that fails is not cosigned and the
   finding is kept; a signed head that contradicts the chain is equivocation evidence and is proven on chain. */
import fs from 'node:fs';
import path from 'node:path';
import { readBatch, checkBatch, splitReceipts } from '../../log/lib/batch.mjs';
import { sampleIndex, headMsg } from '../../log/lib/receipt.mjs';
import { inclusionPath } from '../../log/lib/merkle.mjs';
import { b58, fromB58, hex, fromHex, equal } from '../../log/lib/bytes.mjs';
import { readAttestation, verifyAttestation } from './attest/index.mjs';

export class Witness {
  constructor({ chain, store, key, owner = null, indexer, stateFile = null, attest = {}, vouch = true, prove = true, bond = null, zeroEverySlots = null, log = () => {} }) {
    Object.assign(this, { chain, store, key, indexer, stateFile, attest, vouch, prove, bond, zeroEverySlots, log });
    this.me = key.publicKey.toBase58();
    this.owner = owner || this.me;
    this.state = this.load();
  }
  load() {
    try { return JSON.parse(fs.readFileSync(this.stateFile, 'utf8')); } catch { return { witness: this.me, attestations: {}, cosigned: {}, findings: [], vouched: {}, proven: {} }; }
  }
  save() {
    if (!this.stateFile) return;
    fs.mkdirSync(path.dirname(this.stateFile), { recursive: true });
    fs.writeFileSync(this.stateFile + '.tmp', JSON.stringify(this.state, null, 1));
    fs.renameSync(this.stateFile + '.tmp', this.stateFile);
  }
  finding(f) {
    const key = `${f.notary}/${f.seq ?? ''}/${f.code}`;
    if (this.state.findings.some(x => `${x.notary}/${x.seq ?? ''}/${x.code}` === key)) return;
    this.state.findings.push({ ...f, at_slot: this.slot });
    this.log(`finding ${f.code} on ${f.notary}${f.seq !== undefined ? ` batch ${f.seq}` : ''}: ${f.detail ?? ''}`);
  }

  async ensureRegistered() {
    if (await this.chain.witness(this.me)) return false;
    const bond = this.bond ?? (await this.chain.config())?.params?.witness_bond ?? 0n;
    await this.chain.send([this.chain.registerWitnessIx({ key: this.me, owner: this.owner, bond })], [this.key]);
    this.log(`registered witness ${this.me} (owner ${this.owner})`);
    return true;
  }

  /** CONTRACT §5: the quote on the store is the recorded one, it verifies, it binds this notary, it measures the registered build */
  async checkAttestation(notaryKey, n) {
    const att = await readAttestation(this.store, notaryKey);
    if (att.platform === 'tdx' && att.quote && !att.collateral) {
      // the CVM has no PCCS egress: the witness fetches the collateral itself (Intel PCS or a PCCS it trusts; signatures are checked anyway)
      try { att.collateral = await this.fetchCollateral(att.quote); } catch (e) { this.finding({ notary: notaryKey, code: 'COLLATERAL_FETCH', detail: e.message }); }
    }
    const r = verifyAttestation({ ...att, programId: this.chain.program.toBytes(), notary: fromB58(notaryKey, 32), quoteHash: Uint8Array.from(Buffer.from(n.quote_hash)),
      expectedMeasurement: Uint8Array.from(Buffer.from(n.measurement)), nowSecs: this.attest.nowSecs, intelRoot: this.attest.intelRoot, arkPins: this.attest.arkPins, tcbOk: this.attest.tcbOk });
    if (r.ok) {
      const m = await this.chain.measurement(n.measurement).catch(() => null);
      if (!m) r.problems.push({ code: 'MEASUREMENT_UNREGISTERED', detail: 'no Measurement account for this digest' });
      else if (m.status !== 1) r.problems.push({ code: 'MEASUREMENT_INACTIVE', detail: `measurement status ${m.status}` });
      r.ok = r.problems.length === 0;
    }
    this.state.attestations[notaryKey] = { ok: r.ok, platform: r.platform, status: r.status ?? null, problems: r.problems, measurement: r.measurement ? hex(r.measurement) : null, slot: this.slot };
    return r;
  }

  async fetchCollateral(quote) {
    const dcap = (await import('@phala/dcap-qvl')).default;
    const url = this.attest.pccsUrl || process.env.APOSTILLE_PCCS_URL || dcap.PHALA_PCCS_URL;
    return dcap.getCollateral(url, Buffer.from(quote));
  }

  async step() {
    await this.indexer.poll();
    const s = this.indexer.state;
    this.slot = s.slot;
    await this.ensureRegistered();
    const out = { cosigned: [], vouched: [], refused: [], proven: [], skipped: [] };
    const params = s.params || {};
    const window = BigInt(params.cosign_window ?? 1500);
    for (const nv of s.notaries) {
      const n = await this.chain.notary(nv.pubkey);
      if (!n) continue;
      const gradeA = n.grade >= 1;
      // attestation once per notary (and again if it changed); vouch while proposed
      if (gradeA && !this.state.attestations[nv.pubkey]?.ok) {
        const r = await this.checkAttestation(nv.pubkey, n);
        if (!r.ok) this.finding({ notary: nv.pubkey, code: 'ATTESTATION', detail: r.problems.map(p => p.code).join(', ') });
      }
      if (gradeA && this.vouch && n.status === 0 && this.state.attestations[nv.pubkey]?.ok && !this.state.vouched[nv.pubkey]) {
        try {
          const sig = await this.chain.send([this.chain.vouchNotaryIx({ witness: this.me, notary: nv.pubkey })], [this.key]);
          this.state.vouched[nv.pubkey] = sig; out.vouched.push({ notary: nv.pubkey, sig });
          this.log(`vouched for notary ${nv.pubkey}: ${sig}`);
        } catch (e) { this.finding({ notary: nv.pubkey, code: 'VOUCH_FAILED', detail: e.code || e.message }); }
      }
      if (gradeA && !this.state.attestations[nv.pubkey]?.ok) continue; // never cosign a Grade A notary whose attestation fails
      const ring = await this.chain.batchLog(n.batch_log);
      if (!ring) continue;
      const batches = Object.values(s.batches).filter(b => b.notary === nv.pubkey && !b.cosigns.some(c => c.witness === this.me) && !this.state.cosigned[`${b.notary}/${b.seq}`]);
      for (const b of batches) {
        const e = ring.entry(BigInt(b.seq));
        if (!e) continue;
        if (BigInt(s.slot) > e.posted_slot + window) continue;
        if (BigInt(await this.chain.slot()) <= e.posted_slot + BigInt(params.cosign_delay ?? 2)) continue; // AP-16: the sample seed is not fixed yet
        if (n.status === 3 && BigInt(b.seq) >= BigInt(n.fault_seq ?? 0)) continue;
        const r = await this.checkOne(nv.pubkey, n, b.seq, e, ring);
        if (r.cosigned) out.cosigned.push(r.cosigned);
        if (r.refused) out.refused.push(r.refused);
        if (r.proven) out.proven.push(r.proven);
        if (r.skipped) out.skipped.push(r.skipped);
      }
    }
    this.save();
    return out;
  }

  async checkOne(notaryKey, n, seq, e, ring) {
    const batch = await readBatch(this.store, notaryKey, seq);
    const c = checkBatch({ programId: this.chain.program.toBytes(), domain: await this.chain.domain(), notary: notaryKey, seq: BigInt(seq), batch, onchain: { seq: e.seq, root: e.root, size: e.size, slot: e.posted_slot }, notaryInfo: { grade: n.grade }, maxLeaves: Number(this.indexer.state.params?.max_leaves ?? 4096) });
    if (!c.ok) {
      const codes = c.problems.map(p => p.code);
      this.finding({ notary: notaryKey, seq: String(seq), code: 'BATCH', detail: [...new Set(codes)].join(', ') });
      // a head the notary signed that contradicts the on-chain root or size: equivocation, provable on chain
      if (this.prove && batch && (codes.includes('CHAIN_ROOT') || codes.includes('CHAIN_SIZE')) && !codes.includes('HEAD_SIG') && !this.state.proven[`${notaryKey}/${seq}`]) {
        try {
          const msg = headMsg(this.chain.program.toBytes(), await this.chain.domain(), fromB58(notaryKey, 32), batch.head);
          const sig = await this.chain.send(this.chain.proveEquivocationIxs({ prover: this.me, recipient: this.owner, notary: notaryKey, batchLog: n.batch_log, seq: BigInt(seq), heads: [{ ...batch.head, msg, sig: batch.head.head_sig }] }), [this.key]);
          this.state.proven[`${notaryKey}/${seq}`] = sig;
          this.log(`proved equivocation of ${notaryKey} at batch ${seq}: ${sig}`);
          return { refused: { seq: String(seq), codes }, proven: { notary: notaryKey, seq: String(seq), kind: 'equivocation', sig } };
        } catch (err) { this.finding({ notary: notaryKey, seq: String(seq), code: 'PROVE_FAILED', detail: err.code || err.message }); }
      }
      return { refused: { seq: String(seq), codes } };
    }
    // A2-18: a batch with no witness budget left pays nothing; cosign it only while it lacks the quorum, and only when it was posted
    // at least zeroEverySlots after the last such batch this witness cosigned for the notary (default min(batch_slots, max_merge_slots) / 2, the program's
    // own limit on budget-less batches), so empty-budget batches cannot drain this witness's fees
    const ce = ring.cosigners(BigInt(seq));
    const params = this.indexer.state.params || {};
    const paying = ce && ce.budget > 0n && ce.earned < Number(params.cosign_k ?? 7);
    if (!paying) {
      const quorum = Number(params.witness_quorum ?? 3), every = this.zeroEverySlots !== null && this.zeroEverySlots !== undefined ? BigInt(this.zeroEverySlots) : (() => { const bs = BigInt(params.batch_slots ?? 150), mm = BigInt(n.max_merge_slots ?? bs); return (bs < mm ? bs : mm) / 2n; })();
      const last = BigInt(this.state.zeroCosign?.[notaryKey] ?? -1e18);
      const now = e.posted_slot;
      if (e.cosigns >= quorum || now - last < every) { this.state.skipped = (this.state.skipped || 0) + 1; return { skipped: { notary: notaryKey, seq: String(seq), reason: 'zero budget' } }; }
      this.zeroNow = now;
    } else this.zeroNow = null;
    const seed = await this.chain.sampleSeed(ring, BigInt(seq), e.posted_slot, BigInt(this.indexer.state.params?.cosign_delay ?? 2));
    if (!seed) return {}; // the slot that seeds the sample is not in SlotHashes yet: next step
    const i = sampleIndex(seed, e.root, this.key.publicKey.toBytes(), e.size);
    const receipt = splitReceipts(batch.receiptsRaw)[i];
    const proof = inclusionPath(c.leaves, i);
    try {
      const sig = await this.chain.send([this.chain.cosignIx({ witness: this.me, notary: notaryKey, seq: BigInt(seq), receipt, proof, batchLog: n.batch_log })], [this.key]);
      this.state.cosigned[`${notaryKey}/${seq}`] = sig;
      if (this.zeroNow !== null) (this.state.zeroCosign ||= {})[notaryKey] = this.zeroNow.toString();
      this.log(`cosigned batch ${seq} of ${notaryKey} (sample ${i}): ${sig}`);
      return { cosigned: { notary: notaryKey, seq: String(seq), sample: i, sig } };
    } catch (err) {
      if (err.code === 'AlreadyCosigned') { this.state.cosigned[`${notaryKey}/${seq}`] = 'already'; return {}; }
      this.finding({ notary: notaryKey, seq: String(seq), code: 'COSIGN_FAILED', detail: err.code || err.message });
      return { refused: { seq: String(seq), codes: ['COSIGN_FAILED'] } };
    }
  }
}
export { equal, fromHex };
