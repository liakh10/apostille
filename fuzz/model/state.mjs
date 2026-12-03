// The program's state machine as apostille/CONTRACT.md (fixed 2026-12-02: §0–§3, §8 on-chain) and SPEC §5/§7 describe it, written
// from the documents, not from program code: notaries with bonds, batches (ring + epochs, BATCH-2 leaf with signers_hash), cosigns and
// witness pay, tabs and capped settles of a signed per-notary meter, the pools, the three faults (AP-14 forfeit, AP-24 earliest seq)
// and CPI `verify` with the §2 return data. Rules CONTRACT leaves open are parameters marked OPEN(n) (fuzz/INVARIANTS.md §Open).
// All money is BigInt lamports. Each operation returns { ok: true, ... } or { ok: false, err } and never throws on bad input.
import { sha256 } from '../lib/rng.mjs';
import * as C from './codec.mjs';
import * as M from './merkle.mjs';

export const DEFAULTS = {
  feePerCall: 50_000n,
  split: { ops: 5500n, witness: 1500n, fidelity: 2000n, treasury: 1000n },
  batchSlots: 150, maxLeaves: 4096, maxMergeSlots: 600, cosignDelay: 2, cosignWindow: 450, cosignK: 7, witnessQuorum: 3,
  epochBatches: 512, ring: 1024, cring: 64, closeDelay: 9000, daySlots: 216_000,
  maxSettle: 1_000_000_000n, faultBps: 1000n, faultCap: 10_000_000_000n, bondTarget: 2_000_000_000n, witnessBond: 0n,
  epochLeaf: 'batch2',            // CONTRACT §3; 'batch1' / 'epoch1' / 'raw' are the superseded drafts kept to show why E1 needs batch2
  lateIfPostedLate: true,         // OPEN(19): a batch posted after issue_slot + max_merge_slots is late too
  batchSpacing: false,            // CONTRACT §2 (A2-01): batch_slots is for the gateway, not enforced on chain (TooSoon is gone)
  freeBatchSpacing: true,         // CONTRACT §2 (A2-18): a zero-budget batch sooner than batch_slots / 2 after the previous one is refused
  verifyBudget: true,             // CONTRACT §2 (A2-18): verify returns the batch's witness_budget
};

export const SPLIT_ORDER = ['ops', 'witness', 'fidelity', 'treasury'];
/** CONTRACT §8: ops/witness/fidelity floored, the treasury takes the rest (vectors `fee_splits`) */
export function splitFee(amount, split) {
  const a = BigInt(amount), out = {};
  let used = 0n;
  for (const k of SPLIT_ORDER.slice(0, 3)) { out[k] = a * split[k] / 10_000n; used += out[k]; }
  out.treasury = a - used;
  return out;
}

/** the batch's leaf in its epoch tree; b = { seq, size, root, slot, cosigns: [witness hex in cosign order] } */
export function epochLeafOf(b, mode = 'batch2') {
  if (mode === 'raw') return Buffer.from(b.root);
  if (mode === 'epoch1') return sha256(Buffer.from([0]), Buffer.from('APOSTILLE-EPOCH-1'), C.u64(b.seq), C.u32(b.size), Buffer.from(b.root));
  if (mode === 'batch1') return sha256(Buffer.from([0]), Buffer.from('APOSTILLE-BATCH-1'), C.u64(b.seq), C.u32(b.size), Buffer.from(b.root), C.u64(b.slot), Buffer.from([b.cosigns.length]));
  return C.batchLeaf(b.seq, b.size, b.root, b.slot, b.cosigns.length, C.signersHash(b.cosigns.map(w => Buffer.from(w, 'hex'))));
}

const min = (...xs) => xs.reduce((a, b) => (b < a ? b : a));

export class World {
  constructor(programId, params = {}) {
    this.pid = Buffer.from(programId);
    this.p = { ...DEFAULTS, ...params, split: { ...DEFAULTS.split, ...(params.split || {}) } };
    this.domain = Buffer.from(params.domain ?? C.MAINNET_DOMAIN);   // CONTRACT §3 v2: Config.domain = the cluster genesis hash
    this.slot = 1000;
    this.notaries = new Map();   // hex(pub) → notary
    this.tabs = new Map();       // id → tab
    this.witnesses = new Map();  // hex(pub) → { earned, bond, index }
    this.pool = { ops: 0n, witness: 0n, fidelity: 0n, treasury: 0n };   // ops = Σ notary income (held on the Notary accounts)
    this.bonds = { notary: 0n, witness: 0n };
    this.witnessAllocated = 0n;
    this.ext = { deposits: 0n, refunds: 0n, witnessClaims: 0n, bounties: 0n, treasuryOut: 0n, opsOut: 0n };
    this.faults = []; this.settles = []; this.nextTab = 1;
  }
  advance(n) { this.slot += n; }
  hex(b) { return Buffer.from(b).toString('hex'); }

  /* ---------------------------------------------------------------- notaries, witnesses, batches */
  addNotary(pub, grade = 0, bond = 0n) {
    bond = BigInt(bond);
    this.notaries.set(this.hex(pub), { pub: Buffer.from(pub), grade, status: 'active', faultSeq: null, faultSlot: null, nextSeq: 0n, batches: new Map(), epochs: new Map(), bond, income: 0n, witnessAccrued: 0n });
    this.bonds.notary += bond; this.ext.deposits += bond;
  }
  notary(pub) { return this.notaries.get(this.hex(pub)); }
  registerWitness(pub, bond = 0n) {
    bond = BigInt(bond); const k = this.hex(pub);
    if (this.witnesses.has(k)) return { ok: false, err: 'AlreadyRegistered' };
    if (bond < this.p.witnessBond) return { ok: false, err: 'BondTooSmall' };
    this.witnesses.set(k, { earned: 0n, bond, index: this.witnesses.size }); this.bonds.witness += bond; this.ext.deposits += bond;
    return { ok: true };
  }
  ringHas(n, seq) { seq = BigInt(seq); return n.batches.has(seq) && seq + BigInt(this.p.ring) >= n.nextSeq; }

  postBatch(pub, { seq, root, size, firstAfter, lastAfter }) {
    const n = this.notary(pub);
    if (!n) return { ok: false, err: 'UnknownNotary' };
    if (n.status !== 'active') return { ok: false, err: 'NotaryNotActive' };
    seq = BigInt(seq);
    if (seq !== n.nextSeq) return { ok: false, err: 'WrongSeq' };
    if (!(size >= 1 && size <= this.p.maxLeaves)) return { ok: false, err: 'BadSize' };
    if (!(firstAfter <= lastAfter && lastAfter <= this.slot)) return { ok: false, err: 'BadAfterRange' };
    const prev = n.batches.get(seq - 1n);
    if (this.p.batchSpacing && prev && size < this.p.maxLeaves && this.slot < prev.slot + this.p.batchSlots) return { ok: false, err: 'TooSoon' };
    const evict = seq - BigInt(this.p.ring);   // E3 / FoldFirst
    if (evict >= 0n && !n.epochs.has(evict / BigInt(this.p.epochBatches))) return { ok: false, err: 'FoldFirst' };
    // AP-26: the cosign entry seq % CRING is reused: the old batch's unearned budget returns to the accrual, then this batch takes it all
    const old = n.batches.get(seq - BigInt(this.p.cring));
    const back = old && old.budget !== undefined && !old.entryGone ? old.budget - old.paid : 0n;
    // A2-18: a batch nobody is paid to witness (zero budget) at most once per batch_slots / 2
    if (this.p.freeBatchSpacing && n.witnessAccrued + back === 0n) {
      if (n.lastFreePost != null && this.slot < n.lastFreePost + Math.floor(this.p.batchSlots / 2)) return { ok: false, err: 'FreeBatchTooSoon' };
      n.lastFreePost = this.slot;
    }
    if (old && old.budget !== undefined && !old.entryGone) { n.witnessAccrued += back; old.paid = old.budget; old.entryGone = true; }
    const budget = n.witnessAccrued; n.witnessAccrued = 0n;
    n.batches.set(seq, { seq, root: Buffer.from(root), size, slot: this.slot, firstAfter, lastAfter, cosigns: [], budget, paid: 0n });
    n.nextSeq = seq + 1n;
    return { ok: true };
  }

  /** seed: the slot hash the caller read (SlotHashes: oldest slot ≥ posted + cosign_delay); the first cosign stores it in the entry */
  cosign(notaryPub, witnessPub, seq, sampleLeaf, proof, seed = null) {
    const n = this.notary(notaryPub); seq = BigInt(seq);
    const b = n && this.ringHas(n, seq) ? n.batches.get(seq) : null;
    if (!b) return { ok: false, err: 'UnknownBatch' };
    if (this.slot <= b.slot + this.p.cosignDelay) return { ok: false, err: 'CosignTooEarly' };
    if (this.slot > b.slot + this.p.cosignWindow) return { ok: false, err: 'CosignWindowClosed' };
    if (b.entryGone) return { ok: false, err: 'CosignEntryGone' };   // its cosign entry (seq % CRING) was reused
    const w = this.hex(witnessPub);
    const wit = this.witnesses.get(w);
    if (!wit) return { ok: false, err: 'UnknownWitness' };
    if (b.cosigns.includes(w)) return { ok: false, err: 'AlreadyCosigned' };
    if (b.cosigns.length >= 16) return { ok: false, err: 'CosignsFull' };   // signers [u32; 16] in the cosign ring
    const sd = b.seed ?? (seed ? Buffer.from(seed) : C.fakeSlotHash(b.slot + this.p.cosignDelay));
    const idx = C.sampleIndex(sd, b.root, witnessPub, b.size);
    if (!M.verifyInclusion(sampleLeaf, idx, b.size, proof, b.root)) return { ok: false, err: 'BadSample' };
    b.seed = sd;
    b.cosigns.push(w);
    b.bondSum = (b.bondSum ?? 0n) + wit.bond;   // FZ-08 (CONTRACT §1 ring entry bond_sum @88): the cosigners' bonds at cosign time
    if (b.cosigns.length <= this.p.cosignK) {  // AP-26: each of the first cosign_k earns budget / cosign_k
      const pay = b.budget / BigInt(this.p.cosignK);
      wit.earned += pay; this.witnessAllocated += pay; b.paid += pay;
    }
    return { ok: true, index: idx };
  }
  claimWitness(witnessPub) {
    const w = this.witnesses.get(this.hex(witnessPub));
    if (!w || w.earned === 0n) return { ok: false, err: 'NothingToClaim' };
    const amt = w.earned; w.earned = 0n;
    this.witnessAllocated -= amt; this.pool.witness -= amt; this.ext.witnessClaims += amt;
    return { ok: true, amount: amt };
  }

  foldEpoch(notaryPub, e) {
    const n = this.notary(notaryPub); e = BigInt(e);
    if (!n) return { ok: false, err: 'UnknownNotary' };
    if (n.epochs.has(e)) return { ok: false, err: 'AlreadyFolded' };
    const E = BigInt(this.p.epochBatches), first = e * E, last = first + E - 1n;
    if (n.nextSeq <= last) return { ok: false, err: 'EpochIncomplete' };
    const bs = [];
    for (let s = first; s <= last; s++) { if (!this.ringHas(n, s)) return { ok: false, err: 'RootEvicted' }; bs.push(n.batches.get(s)); }
    if (this.slot <= bs[bs.length - 1].slot + this.p.cosignWindow) return { ok: false, err: 'CosignWindowOpen' };  // E2
    const leaves = bs.map(b => epochLeafOf(b, this.p.epochLeaf));
    n.epochs.set(e, { root: M.foldRoot(leaves), count: bs.length, first, leaves });
    return { ok: true };
  }

  /* ---------------------------------------------------------------- verify (CPI), return data per CONTRACT §2 */
  _gate(n, r, seq) {
    if (!n) return 'UnknownNotary';
    if (r.version !== 1 || (r.flags & C.FLAG.RESERVED) || C.grade(r.flags) === 3) return 'BadReceipt';
    if (C.grade(r.flags) > n.grade) return 'GradeAboveNotary';
    if (n.faultSeq !== null && seq >= n.faultSeq) return 'NotaryFaulted';
    return null;
  }
  _returnData(r, n, b, lh, viaEpoch) {
    const sh = C.signersHash(b.cosigns.map(w => Buffer.from(w, 'hex')));
    const known = !viaEpoch && !b.entryGone;   // CONTRACT §2: signers known while the cosign ring holds the batch
    const STATUS = { proposed: 0, active: 1, retired: 2, faulted: 3 };
    const sig = known ? b.cosigns.map(w => this.witnesses.get(w)?.index ?? -1) : [];
    return {
      version: 2, leaf: lh.toString('hex'), grade: n.grade, notary: n.pub.toString('hex'), notary_faulted: n.status === 'faulted',
      // VerifyResult v2 (CONTRACT §3 stable interface): the notary's index, status and fault seq inside, fixed-size signers
      notary_index: n.index ?? 0, notary_status: STATUS[n.status], notary_fault_seq: String(n.faultSeq ?? (1n << 64n) - 1n), via_epoch: !!viaEpoch,
      signers_known: known, signers_n: sig.length, signers_fixed: [...sig, ...Array(16 - sig.length).fill(0)].slice(0, 16),
      batch_seq: String(b.seq), leaf_index: r.leaf_index, batch_size: b.size, after_slot: String(r.after_slot), before_slot: String(b.slot),
      witnesses: b.cosigns.length, witnessed: b.cosigns.length >= this.p.witnessQuorum, signers_hash: sh.toString('hex'),
      ...(this.p.verifyBudget ? { witness_budget: String(known ? (b.budget ?? 0n) : 0n) } : {}),   // A2-18: 0 when unknown
      signers: known ? b.cosigns.map(w => this.witnesses.get(w)?.index ?? -1) : null,
      signers_bond: String(!viaEpoch ? (b.bondSum ?? 0n) : 0n),   // CONTRACT §2 (67c97ae): from the ring entry, 0 through an epoch
      model_requested_hash: sha256(Buffer.from(String(r.model_requested))).toString('hex'), model_reported_hash: sha256(Buffer.from(String(r.model_reported))).toString('hex'),
      request_commit: Buffer.from(r.request_commit).toString('hex'), response_commit: Buffer.from(r.response_commit).toString('hex'),
      usage_in: r.usage_in, usage_out: r.usage_out, tab: Buffer.from(r.tab).toString('hex'), flags: r.flags,
    };
  }
  /** NotaryStatus v1 (CONTRACT §3 stable interface) as the model sees the notary */
  notaryStatus(pub) {
    const n = this.notary(pub); if (!n) return null;
    const STATUS = { proposed: 0, active: 1, retired: 2, faulted: 3 };
    return { version: 1, notary: n.pub.toString('hex'), index: n.index ?? 0, grade: n.grade, status: STATUS[n.status], faulted: n.status === 'faulted',
      fault_seq: String(n.faultSeq ?? (1n << 64n) - 1n), fault_slot: String(n.faultSlot ?? 0), fault_kind: n.faultKind ?? 0, next_seq: String(n.nextSeq),
      activated_slot: String(n.activatedSlot ?? 0), retired_slot: String(n.retiredSlot ?? 0) };
  }
  /** ring path */
  verify(receipt, proof) {
    let bytes; try { bytes = C.encodeReceipt(receipt); } catch { return { ok: false, err: 'BadReceipt' }; }
    const n = this.notary(receipt.notary), seq = BigInt(receipt.batch_seq), g = this._gate(n, receipt, seq); if (g) return { ok: false, err: g };
    if (!this.ringHas(n, seq)) return { ok: false, err: 'UnknownBatch' };
    const b = n.batches.get(seq);
    // V2: a batch slotted at or after the fault slot never verifies (unreachable while a faulted notary cannot post; defence in depth)
    if (n.faultSlot !== null && b.slot >= n.faultSlot) return { ok: false, err: 'NotaryFaulted' };
    if (BigInt(receipt.after_slot) > BigInt(b.slot)) return { ok: false, err: 'AfterBeyondBatch' };
    const lh = C.leafOfBytes(bytes);
    if (!M.verifyInclusion(lh, receipt.leaf_index, b.size, proof, b.root)) return { ok: false, err: 'BadProof' };
    return { ok: true, data: this._returnData(receipt, n, b, lh, false) };
  }
  /** epoch path: rec = { seq, root, size, slot, cosigners: [hex] } supplied by the caller, bound by the epoch proof */
  verifyEpoch(receipt, proof, rec, epochProof) {
    let bytes; try { bytes = C.encodeReceipt(receipt); } catch { return { ok: false, err: 'BadReceipt' }; }
    const n = this.notary(receipt.notary), seq = BigInt(receipt.batch_seq), g = this._gate(n, receipt, seq); if (g) return { ok: false, err: g };
    const E = BigInt(this.p.epochBatches), ep = n.epochs.get(seq / E);
    if (!ep) return { ok: false, err: 'UnknownEpoch' };
    if (BigInt(rec.seq) !== seq) return { ok: false, err: 'BadProof' };
    const mode = this.p.epochLeaf;
    const b = { seq, size: rec.size, root: rec.root, slot: rec.slot, cosigns: mode === 'batch2' ? (rec.cosigners || []) : Array.from({ length: rec.cosigns ?? 0 }, () => '00'.repeat(32)) };
    if (!M.verifyInclusion(epochLeafOf(b, mode), Number(seq - ep.first), ep.count, epochProof, ep.root)) return { ok: false, err: 'BadEpochProof' };
    if (BigInt(receipt.after_slot) > BigInt(rec.slot)) return { ok: false, err: 'AfterBeyondBatch' };
    const lh = C.leafOfBytes(bytes);
    if (!M.verifyInclusion(lh, receipt.leaf_index, rec.size, proof, rec.root)) return { ok: false, err: 'BadProof' };
    const data = this._returnData(receipt, n, b, lh, true);
    if (mode === 'epoch1' || mode === 'raw') { data.before_slot = null; data.witnesses = null; data.witnessed = null; data.signers_hash = null; data.signers_bond = null; }
    if (mode === 'batch1') { data.signers_hash = null; data.signers_bond = null; }
    return { ok: true, data };
  }

  /* ---------------------------------------------------------------- faults (CONTRACT §2: AP-14 forfeit, AP-24 earliest seq) */
  _open(pub, seq) {
    const n = this.notary(pub);
    if (!n) return [null, 'UnknownNotary'];
    if (n.faultSeq !== null && BigInt(seq) >= n.faultSeq) return [n, 'AlreadyFaulted'];
    return [n, null];
  }
  _pay(n, kind, prover, seq) {
    const fundBefore = this.pool.fidelity, wBonds = this.bonds.witness;
    const forfeited = n.bond + n.income;
    this.bonds.notary -= n.bond; this.pool.ops -= n.income; this.pool.fidelity += forfeited;
    const bounty = min(this.p.faultCap, fundBefore * this.p.faultBps / 10_000n, forfeited);
    n.bond = 0n; n.income = 0n; n.status = 'faulted';
    n.faultSeq = n.faultSeq === null ? BigInt(seq) : min(n.faultSeq, BigInt(seq));
    if (n.faultSlot === null) { n.faultSlot = this.slot; n.faultKind = kind.startsWith('omission') ? 1 : kind.startsWith('late') ? 2 : 3; }   // OPEN(25): the first proof's kind
    this.pool.fidelity -= bounty; this.ext.bounties += bounty;
    this.faults.push({ kind, notary: n.pub.toString('hex'), seq: BigInt(seq), bounty, forfeited, fundBefore, fundAfter: this.pool.fidelity, wBondsBefore: wBonds, wBondsAfter: this.bonds.witness, slot: this.slot, prover });
    return { ok: true, bounty, forfeited, fundBefore, fundAfter: this.pool.fidelity };
  }
  _promiseOk(n, p, sig) { return C.verifySig(n.pub, C.promiseMsg(this.pid, this.domain, n.pub, p.seq, p.index, p.leaf, p.issueSlot), sig); }

  /** promise = { seq, index, leaf, issueSlot }; other = { leaf, proof } or null when the batch's size ≤ index */
  proveOmission(notaryPub, promise, sig, other, prover = 'x') {
    const seq = BigInt(promise.seq);
    const [n, e] = this._open(notaryPub, seq); if (e) return { ok: false, err: e };
    if (!this._promiseOk(n, promise, sig)) return { ok: false, err: 'BadSignature' };
    if (!this.ringHas(n, seq)) return { ok: false, err: 'UnknownBatch' };
    const b = n.batches.get(seq);
    if (promise.index >= b.size) return this._pay(n, 'omission-size', prover, seq);
    if (!other) return { ok: false, err: 'NoEvidence' };
    if (Buffer.from(other.leaf).equals(Buffer.from(promise.leaf))) return { ok: false, err: 'SameLeaf' };
    if (!M.verifyInclusion(other.leaf, promise.index, b.size, other.proof, b.root)) return { ok: false, err: 'BadProof' };
    return this._pay(n, 'omission', prover, seq);
  }
  /** CONTRACT §3: due by issue_slot + max_merge_slots; an issue slot in the future is itself a fault */
  proveLate(notaryPub, promise, sig, prover = 'x') {
    const seq = BigInt(promise.seq);
    const [n, e] = this._open(notaryPub, seq); if (e) return { ok: false, err: e };
    if (!this._promiseOk(n, promise, sig)) return { ok: false, err: 'BadSignature' };
    const issue = BigInt(promise.issueSlot), due = issue + BigInt(this.p.maxMergeSlots), now = BigInt(this.slot);
    if (issue > now) return this._pay(n, 'late-future-issue', prover, seq);
    const b = n.batches.get(seq);
    if (b) { if (this.p.lateIfPostedLate && BigInt(b.slot) > due) return this._pay(n, 'late-posted', prover, seq); return { ok: false, err: 'BatchPosted' }; }
    if (seq < n.nextSeq) return { ok: false, err: 'BatchPosted' };
    if (now <= due) return { ok: false, err: 'NotLateYet' };
    return this._pay(n, 'late', prover, seq);
  }
  /** heads { programId, notary, seq, size, root, firstAfter, lastAfter }; b null → the head contradicts the chain */
  proveEquivocation(notaryPub, a, sigA, b, sigB, prover = 'x') {
    const seq = BigInt(a.seq);
    const [n, e] = this._open(notaryPub, seq); if (e) return { ok: false, err: e };
    // the program rebuilds the head from its own program id and domain: a head signed for another cluster never verifies (A2-09)
    const okHead = (h, s) => h && Buffer.from(h.programId).equals(this.pid) && Buffer.from(h.domain ?? this.domain).equals(this.domain) && Buffer.from(h.notary).equals(n.pub) &&
      C.verifySig(n.pub, C.headMsg(this.pid, this.domain, h.notary, h.seq, h.size, h.root, h.firstAfter ?? 0n, h.lastAfter ?? 0n), s);
    if (!okHead(a, sigA)) return { ok: false, err: 'BadHeadA' };
    const differ = (x, y) => !Buffer.from(x.root).equals(Buffer.from(y.root)) || Number(x.size) !== Number(y.size);
    if (b) {
      if (!okHead(b, sigB)) return { ok: false, err: 'BadHeadB' };
      if (BigInt(b.seq) !== seq) return { ok: false, err: 'DifferentSeq' };
      if (!differ(a, b)) return { ok: false, err: 'NoConflict' };
      return this._pay(n, 'equivocation', prover, seq);
    }
    if (!this.ringHas(n, seq)) return { ok: false, err: 'UnknownBatch' };
    if (!differ(a, n.batches.get(seq))) return { ok: false, err: 'NoConflict' };
    return this._pay(n, 'equivocation-chain', prover, seq);
  }

  /* ---------------------------------------------------------------- tabs and settle (CONTRACT §8) */
  openTab(owner, deposit, dailyCap, minGrade = 0) {
    deposit = BigInt(deposit); dailyCap = BigInt(dailyCap);
    if (deposit <= 0n) return { ok: false, err: 'ZeroDeposit' };
    const id = this.nextTab++;
    this.tabs.set(id, { id, owner, balance: deposit, deposited: deposit, settled: 0n, fee: this.p.feePerCall, minGrade, dailyCap, day: -1, daySpent: 0n,
      generation: this.slot, meters: new Map(), closeAt: null, closed: false });
    this.ext.deposits += deposit;
    return { ok: true, id };
  }
  topUp(id, amount) {
    const t = this.tabs.get(id); amount = BigInt(amount);
    if (!t || t.closed) return { ok: false, err: 'TabClosed' };
    if (amount <= 0n) return { ok: false, err: 'ZeroDeposit' };
    if (t.closeAt !== null) return { ok: false, err: 'Closing' };
    t.balance += amount; t.deposited += amount; this.ext.deposits += amount;
    return { ok: true };
  }
  /** the notary's signed cumulative meter: as many new paid calls as fit in min(balance, daily room, max_settle) are charged */
  settle(notaryPub, id, paidCumulative, generation = null, tokens = null) {
    const n = this.notary(notaryPub);
    if (!n || n.status !== 'active') return { ok: false, err: 'NotaryNotActive' };
    const t = this.tabs.get(id); paidCumulative = BigInt(paidCumulative);
    if (!t || t.closed) return { ok: false, err: 'TabClosed' };
    if (generation !== null && BigInt(generation) !== BigInt(t.generation)) return { ok: false, err: 'WrongGeneration' };
    if (n.grade < t.minGrade) return { ok: false, err: 'GradeTooLow' };
    const k = this.hex(notaryPub);
    if (!t.meters.has(k) && t.meters.size >= 4) return { ok: false, err: 'TooManyNotaries' };
    const done = t.meters.get(k) ?? 0n, tk = t.tokens?.get(k) ?? { tin: 0n, tout: 0n };
    const tin = tokens ? BigInt(tokens.tin) : tk.tin, tout = tokens ? BigInt(tokens.tout) : tk.tout;
    // every counter of the signed meter is cumulative: none may go back (MeterBackwards); a message that moves nothing is refused
    if (paidCumulative < done || tin < tk.tin || tout < tk.tout) return { ok: false, err: 'MeterBackwards' };
    if (paidCumulative === done && tin === tk.tin && tout === tk.tout) return { ok: false, err: 'NothingToSettle' };
    const fee = min(t.fee, this.p.feePerCall);
    const day = Math.floor(this.slot / this.p.daySlots);
    const spent = t.day === day ? t.daySpent : 0n;
    const room = min(t.balance, t.dailyCap - spent < 0n ? 0n : t.dailyCap - spent, this.p.maxSettle);
    const calls = fee === 0n ? paidCumulative - done : min(paidCumulative - done, room / fee);
    const delta = calls * fee;
    if (calls === 0n && tin === tk.tin && tout === tk.tout) return { ok: false, err: 'NothingToSettle' };
    t.meters.set(k, done + calls); (t.tokens ||= new Map()).set(k, { tin, tout });
    t.day = day; t.daySpent = spent + delta; t.settled += delta; t.balance -= delta;
    const s = splitFee(delta, this.p.split);
    // ops share: the notary's bond up to bond_target, then its ops earnings (both forfeited on a fault)
    const toBond = min(s.ops, this.p.bondTarget > n.bond ? this.p.bondTarget - n.bond : 0n);
    n.bond += toBond; this.bonds.notary += toBond; n.income += s.ops - toBond; this.pool.ops += s.ops - toBond;
    this.pool.witness += s.witness; this.pool.fidelity += s.fidelity; this.pool.treasury += s.treasury;
    n.witnessAccrued += s.witness;   // AP-26: the witness share accrues to the settling notary until its next batch
    this.settles.push({ tab: id, delta, calls, day, slot: this.slot, split: s });
    return { ok: true, delta, calls, split: s };
  }
  requestClose(id, who) {
    const t = this.tabs.get(id);
    if (!t || t.closed) return { ok: false, err: 'TabClosed' };
    if (who !== t.owner) return { ok: false, err: 'NotOwner' };
    if (t.closeAt !== null) return { ok: false, err: 'Closing' };
    t.closeAt = this.slot + this.p.closeDelay; return { ok: true };
  }
  /** permissionless after close_delay; everything left goes to the owner */
  closeTab(id) {
    const t = this.tabs.get(id);
    if (!t || t.closed) return { ok: false, err: 'TabClosed' };
    if (t.closeAt === null || this.slot < t.closeAt) return { ok: false, err: 'CloseDelay' };
    const amt = t.balance; t.balance = 0n; t.closed = true; this.ext.refunds += amt;
    return { ok: true, amount: amt };
  }
  withdrawTreasury(amount) {
    amount = BigInt(amount);
    if (amount <= 0n || amount > this.pool.treasury) return { ok: false, err: 'OverTreasury' };
    this.pool.treasury -= amount; this.ext.treasuryOut += amount; return { ok: true };
  }
  /** draw_ops: the notary's ops payer takes from that notary's own earnings */
  drawOps(notaryPub, amount) {
    amount = BigInt(amount); const n = this.notary(notaryPub);
    if (!n || n.status !== 'active') return { ok: false, err: 'NotaryNotActive' };
    if (amount <= 0n || amount > n.income) return { ok: false, err: 'OverOps' };
    n.income -= amount; this.pool.ops -= amount; this.ext.opsOut += amount; return { ok: true };
  }

  /* ---------------------------------------------------------------- invariants over the whole state */
  invariants() {
    const bad = [];
    let tabs = 0n; for (const t of this.tabs.values()) tabs += t.balance;
    const held = this.pool.ops + this.pool.witness + this.pool.fidelity + this.pool.treasury + this.bonds.notary + this.bonds.witness;
    const out = this.ext.refunds + this.ext.witnessClaims + this.ext.bounties + this.ext.treasuryOut + this.ext.opsOut;
    if (tabs + held !== this.ext.deposits - out) bad.push(`L1 conservation: tabs ${tabs} + held ${held} ≠ deposits ${this.ext.deposits} − out ${out}`);
    for (const [k, v] of Object.entries(this.pool)) if (v < 0n) bad.push(`L2 pool ${k} negative ${v}`);
    if (this.witnessAllocated > this.pool.witness) bad.push(`L3 witness earned ${this.witnessAllocated} > pool ${this.pool.witness}`);
    // L3 exact: the witness pool = unclaimed earnings + every notary's accrual + every unpaid batch budget
    let acc = 0n; for (const n of this.notaries.values()) { acc += n.witnessAccrued; for (const b of n.batches.values()) acc += (b.budget ?? 0n) - (b.paid ?? 0n); }
    if (this.witnessAllocated + acc !== this.pool.witness) bad.push(`L3 witness pool ${this.pool.witness} ≠ earned ${this.witnessAllocated} + accrued/budgets ${acc}`);
    let earned = 0n, wb = 0n; for (const w of this.witnesses.values()) { earned += w.earned; wb += w.bond; }
    if (earned !== this.witnessAllocated) bad.push(`L3 Σ earned ${earned} ≠ allocated ${this.witnessAllocated}`);
    if (wb !== this.bonds.witness) bad.push(`L5 Σ witness bonds ${wb} ≠ ${this.bonds.witness}`);
    let nb = 0n, inc = 0n;
    for (const n of this.notaries.values()) { nb += n.bond; inc += n.income; if (n.status === 'faulted' && (n.bond || n.income)) bad.push('F6 a faulted notary keeps bond or earnings'); }
    if (nb !== this.bonds.notary) bad.push(`L5 Σ notary bonds ${nb} ≠ ${this.bonds.notary}`);
    if (inc !== this.pool.ops) bad.push(`L6 Σ notary earnings ${inc} ≠ ops ${this.pool.ops}`);
    for (const t of this.tabs.values()) {
      if (t.balance < 0n) bad.push(`S1 tab ${t.id} negative`);
      if (t.settled + t.balance + (t.closed ? 0n : 0n) > t.deposited) bad.push(`S2 tab ${t.id} settled + balance > deposited`);
      if (t.daySpent > t.dailyCap) bad.push(`S3 tab ${t.id} day spent ${t.daySpent} > cap ${t.dailyCap}`);
    }
    const perDay = new Map();
    for (const s of this.settles) {
      if (s.delta > this.p.maxSettle) bad.push(`S4 settle ${s.delta} > max_settle`);
      const k = `${s.tab}:${s.day}`; perDay.set(k, (perDay.get(k) || 0n) + s.delta);
      if (SPLIT_ORDER.reduce((a, k) => a + s.split[k], 0n) !== s.delta) bad.push('S5 split ≠ fee');
    }
    for (const [k, v] of perDay) { const t = this.tabs.get(Number(k.split(':')[0])); if (v > t.dailyCap) bad.push(`S3 tab-day ${k} Σ ${v} > cap ${t.dailyCap}`); }
    const paid = new Map();
    for (const f of this.faults) {
      if (f.fundAfter < f.fundBefore) bad.push(`F6 a fault shrank the Fidelity Fund ${f.fundBefore} → ${f.fundAfter}`);
      if (f.bounty > f.forfeited) bad.push(`F6 bounty ${f.bounty} > forfeited ${f.forfeited}`);
      if (f.wBondsAfter !== f.wBondsBefore) bad.push('F7 a fault changed witness bonds');
      const p = paid.get(f.notary) || { b: 0n, f: 0n }; p.b += f.bounty; p.f += f.forfeited; paid.set(f.notary, p);
    }
    for (const [k, p] of paid) if (p.b > p.f) bad.push(`F2 notary ${k.slice(0, 8)} paid ${p.b} > forfeited ${p.f}`);
    for (const n of this.notaries.values()) if (n.faultSeq !== null) for (const b of n.batches.values()) if (b.slot > n.faultSlot) bad.push(`F3 batch ${b.seq} posted after the fault`);
    return bad;
  }
}
