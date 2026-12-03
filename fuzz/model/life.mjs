// Round 2 of the model: the lives around the log, from CONTRACT §1/§2/§8, SPEC §5 and §14.11, LAUNCH "Closing" (never from program
// code). Measurements (proposed → active after measurement_delay → retired), notaries of grade A (vouches with witness bond and age
// thresholds, quorum weight, a genesis witness while genesis_required), retire and the bond back after unbond_slots, witness leave
// and its bond back after witness_unbond, the holder exemption (one Holder per owner, quota per owner per day, AP-13 disclosed), and
// the one-run wind-down (close_begin, then every tab, witness, holder, epoch, notary, measurement, then the pools and the config to the
// dev: every lamport back to whoever it belongs to, no account left). Rules the documents leave open are OPEN(20+) in INVARIANTS.md.
// Money stays BigInt lamports above rent; rents are the driver's business (it reads them from the runtime's rent, not from here).
import { World } from './state.mjs';

const min = (...xs) => xs.reduce((a, b) => (b < a ? b : a));
const NO = err => ({ ok: false, err });

export const LIFE_DEFAULTS = {
  measurementDelay: 216_000, notaryDelay: 9_000, unbondSlots: 432_000, witnessUnbond: 216_000,
  vouchQuorum: 2, vouchMinBond: 100_000_000n, vouchAge: 432_000, vouchWeightCap: 1_000_000_000n, vouchQuorumBond: 200_000_000n,
  exemptQuota: 2000, exemptSlots: 216_000, holderMin: 1_000_000n, minTabDeposit: 1_000_000n, maxTabDeposit: 100_000_000_000n,
  // CONTRACT §2 (A2-07): a retired notary settles only within retire_settle_slots after retire_notary (FZ-12: only if it was activated);
  // free_meter frees its slots after that window. OPEN(22): "within" = slot ≤ retired + window, "after" = slot > retired + window.
  retireSettleSlots: 9_000,
  // CONTRACT §8 (A2-04/A2-16, round 3): per-notary reservations of a tab's deposit (`reserve`); settles bounded by the unspent part.
  reservations: true,
};
const WALLET = 'wallet';   // FZ-11: a witness owner must be a system account (a wallet)

export class Life extends World {
  constructor(programId, params = {}) {
    super(programId, { ...LIFE_DEFAULTS, ...params });
    this.measurements = new Map();   // hex(digest) → { status, activeAfter }
    this.holders = new Map();        // owner (base58) → { tab, until, day, used }
    this.genesisRequired = true; this.closing = false; this.paused = 0; this.rootMint = false;
    this.witnessSeq = 0; this.notarySeq = 0;
    this.ledger = { witnessBondsBack: 0n, notaryBondsBack: 0n, closedToOwners: 0n, closedToOps: 0n, poolsToDev: 0n };
    this.notes = new Set();
  }

  /* ------------------------------------------------ measurements (SPEC §5: notice before a build counts) */
  proposeMeasurement(digest) {
    const k = this.hex(digest);
    if (this.closing) return NO('Closing');
    if (this.measurements.has(k)) return NO('Exists');
    this.measurements.set(k, { status: 'proposed', activeAfter: this.slot + this.p.measurementDelay });
    return { ok: true };
  }
  activateMeasurement(digest) {
    const m = this.measurements.get(this.hex(digest));
    if (!m || m.status !== 'proposed') return NO('MeasurementState');
    if (this.slot < m.activeAfter) return NO('TooEarly');
    m.status = 'active'; return { ok: true };
  }
  retireMeasurement(digest) {
    const m = this.measurements.get(this.hex(digest));
    if (!m || m.status === 'retired') return NO('MeasurementState');
    m.status = 'retired'; return { ok: true };
  }

  /* ------------------------------------------------ notaries (CONTRACT §2 "Notary life") */
  proposeNotary(pub, grade, digest = null, opsPayer = null) {
    if (this.closing) return NO('Closing');
    if (this.notary(pub)) return NO('Exists');
    if (grade > 2) return NO('BadGrade');
    if (grade === 0 && digest) return NO('BadGrade');
    if (grade > 0) { const m = digest && this.measurements.get(this.hex(digest)); if (!m || m.status === 'retired') return NO('BadGrade'); }
    this.notaries.set(this.hex(pub), { pub: Buffer.from(pub), grade, status: 'proposed', wasActive: false, digest: digest ? this.hex(digest) : null, opsPayer, proposedSlot: this.slot,
      activateAfter: this.slot + this.p.notaryDelay, vouches: [], weight: 0n, genesisVouch: false, retiredSlot: null,
      faultSeq: null, faultSlot: null, nextSeq: 0n, batches: new Map(), epochs: new Map(), bond: 0n, income: 0n, witnessAccrued: 0n, index: this.notarySeq++ });
    return { ok: true };
  }
  /** a vouch counts from a serving witness with bond ≥ vouch_min_bond and age ≥ vouch_age (or genesis), weight min(bond, cap) */
  vouch(notaryPub, witnessPub) {
    const n = this.notary(notaryPub), w = this.witnesses.get(this.hex(witnessPub));
    if (!n || n.status !== 'proposed') return NO('NotaryState');
    if (!w || w.closed) return NO('UnknownWitness');
    if (w.leaveAt !== null) return NO('NotEligible');          // OPEN(21): a leaving witness no longer vouches (nor cosigns)
    if (w.bond < this.p.vouchMinBond) return NO('NotEligible');
    if (!w.genesis && this.slot < w.registered + this.p.vouchAge) return NO('NotEligible');
    // FZ-14: a witness registered after the proposal cannot vouch for it. OPEN(23): one slot counts as "after" (registered < proposed)
    if (!(w.registered < n.proposedSlot)) return NO('NotEligible');
    if (n.vouches.includes(this.hex(witnessPub))) return NO('AlreadyVouched');
    if (n.vouches.length >= 32) return NO('VouchesFull');
    n.vouches.push(this.hex(witnessPub)); n.weight += min(w.bond, this.p.vouchWeightCap); n.genesisVouch ||= !!w.genesis;
    return { ok: true };
  }
  activateNotary(pub) {
    const n = this.notary(pub);
    if (!n || n.status !== 'proposed') return NO('NotaryState');
    if (this.slot < n.activateAfter) return NO('TooEarly');
    if (n.grade > 0) {
      const m = this.measurements.get(n.digest);
      if (!m || m.status !== 'active') return NO('BadGrade');
      if (n.vouches.length < this.p.vouchQuorum || n.weight < this.p.vouchQuorumBond || (this.genesisRequired && !n.genesisVouch)) return NO('NoQuorum');
      // note only: weight that came from witnesses now leaving or gone (vouches are counted when cast; witnesses are never slashed)
      const gone = n.vouches.filter(k => { const w = this.witnesses.get(k); return !w || w.closed || w.leaveAt !== null; });
      if (gone.length) this.notes.add('a grade A quorum counted vouches of witnesses that had since asked to leave or closed (vouches weigh at vouch time)');
    }
    n.status = 'active'; n.wasActive = true; n.activatedSlot = this.slot; return { ok: true };
  }
  retireNotary(pub) {
    const n = this.notary(pub);
    if (!n || (n.status !== 'proposed' && n.status !== 'active')) return NO('NotaryState');
    n.status = 'retired'; n.retiredSlot = this.slot;
    // A2-07: no batch of a retired notary will carry a witness budget: the accrual unassigned at retirement goes to the treasury
    const acc = n.witnessAccrued; n.witnessAccrued = 0n; this.pool.witness -= acc; this.pool.treasury += acc;
    return { ok: true, toTreasury: acc };
  }
  /** settle window (CONTRACT §2 A2-07, FZ-12): activated, and active or retired within retire_settle_slots */
  maySettle(n) { return !!n && n.wasActive && (n.status === 'active' || (n.status === 'retired' && this.slot <= n.retiredSlot + this.p.retireSettleSlots)); }
  /** CONTRACT §2: retired → bond back after unbond_slots (to the ops payer); never once faulted */
  withdrawBond(pub) {
    const n = this.notary(pub);
    if (!n || n.status !== 'retired') return NO('NotaryState');
    if (this.slot < n.retiredSlot + this.p.unbondSlots) return NO('TooEarly');
    if (n.bond === 0n) return NO('NothingToMove');
    const amt = n.bond; n.bond = 0n; this.bonds.notary -= amt; this.ext.refunds += amt; this.ledger.notaryBondsBack += amt;
    return { ok: true, amount: amt };
  }
  drawOps(pub, amount) {
    const n = this.notary(pub);
    if (!n || (n.status !== 'active' && n.status !== 'retired') || !n.wasActive) return NO('NotaryState');   // FZ-12
    amount = BigInt(amount);
    if (amount <= 0n || amount > n.income) return NO('OverOps');
    n.income -= amount; this.pool.ops -= amount; this.ext.opsOut += amount; return { ok: true };
  }
  _open(pub, seq) {
    const n = this.notary(pub);
    if (!n) return [null, 'UnknownNotary'];
    if (n.status === 'proposed') return [n, 'NotaryState'];
    return super._open(pub, seq);
  }

  /* ------------------------------------------------ witnesses (CONTRACT §2 AP-15, SPEC §5) */
  /** ownerKind: what the owner account is when registering ('wallet' = system-owned; anything else is refused, FZ-11) */
  registerWitness(pub, bond = 0n, owner = null, ownerKind = WALLET) {
    bond = BigInt(bond); const k = this.hex(pub), old = this.witnesses.get(k);
    if (this.closing) return NO('Closing');
    if (this.paused & 2) return NO('Paused');
    if (ownerKind !== WALLET) return NO('WrongRecipient');
    if (old && !old.closed) return NO('AlreadyRegistered');
    if (bond < this.p.witnessBond) return NO('BondTooSmall');
    this.witnesses.set(k, { earned: 0n, bond, index: this.witnessSeq++, owner, registered: this.slot, genesis: false, leaveAt: null, closed: false });
    this.bonds.witness += bond; this.ext.deposits += bond;
    return { ok: true };
  }
  setGenesis(pub) {
    const w = this.witnesses.get(this.hex(pub));
    if (!this.genesisRequired) return NO('NotEligible');
    if (!w || w.closed) return NO('UnknownWitness');
    w.genesis = true; return { ok: true };
  }
  endGenesis() { this.genesisRequired = false; return { ok: true }; }
  requestLeave(pub) {
    const w = this.witnesses.get(this.hex(pub));
    if (!w || w.closed) return NO('UnknownWitness');
    if (w.leaveAt !== null) return NO('NotEligible');
    w.leaveAt = this.slot + this.p.witnessUnbond; return { ok: true };
  }
  /** by its key after witness_unbond slots from request_leave, or by the admin while closing: earnings + bond (+ rent) to its owner */
  closeWitness(pub, byAdmin = false) {
    const w = this.witnesses.get(this.hex(pub));
    if (!w || w.closed) return NO('UnknownWitness');
    const leaving = w.leaveAt !== null && this.slot >= w.leaveAt;
    if (!(byAdmin ? this.closing : leaving)) return NO('NotWitness');
    const amt = w.earned + w.bond;
    this.witnessAllocated -= w.earned; this.pool.witness -= w.earned; this.ext.witnessClaims += w.earned;
    this.bonds.witness -= w.bond; this.ext.refunds += w.bond; this.ledger.witnessBondsBack += w.bond;
    w.earned = 0n; w.bond = 0n; w.closed = true;
    return { ok: true, amount: amt };
  }
  cosign(notaryPub, witnessPub, seq, sampleLeaf, proof, seed = null) {
    const w = this.witnesses.get(this.hex(witnessPub));
    if (!w || w.closed) return NO('UnknownWitness');
    if (w.leaveAt !== null) return NO('NotEligible');      // OPEN(21)
    const n = this.notary(notaryPub);
    if (n && n.faultSeq !== null && BigInt(seq) >= n.faultSeq) return NO('FaultedBatch');
    return super.cosign(notaryPub, witnessPub, seq, sampleLeaf, proof, seed);
  }
  claimWitness(pub) {
    const w = this.witnesses.get(this.hex(pub));
    if (!w || w.closed) return NO('UnknownWitness');
    return super.claimWitness(pub);
  }

  /* ------------------------------------------------ tabs, holder exemption (CONTRACT §8) */
  openTab(owner, deposit, dailyCap, minGrade = 0) {
    deposit = BigInt(deposit); dailyCap = BigInt(dailyCap);
    if (this.closing) return NO('Closing');
    if (this.paused & 1) return NO('Paused');
    if (deposit < this.p.minTabDeposit || deposit > this.p.maxTabDeposit) return NO('BadDeposit');
    if (dailyCap < (this.p.feePerCall > 1n ? this.p.feePerCall : 1n)) return NO('BadCap');
    if (minGrade > 2) return NO('BadGrade');
    const r = super.openTab(owner, deposit, dailyCap, minGrade);
    if (r.ok) { const t = this.tabs.get(r.id); t.tokens = new Map(); t.exempts = new Map(); t.res = new Map(); }
    return r;
  }
  topUp(id, amount) {
    const t = this.tabs.get(id); amount = BigInt(amount);
    if (this.closing) return NO('Closing');
    if (this.paused & 1) return NO('Paused');
    if (t && !t.closed && t.balance + amount > this.p.maxTabDeposit) return NO('BadDeposit');
    return super.topUp(id, amount);
  }
  /** the owner's token account of the root mint with ≥ holder_min whole tokens points the owner's one Holder at this tab */
  refreshExempt(id, { accountOwner, mintOk, whole, signer }) {
    const t = this.tabs.get(id);
    if (this.closing) return NO('Closing');
    if (!this.rootMint) return NO('NoRootMint');
    if (!t || t.closed) return NO('TabClosed');
    if (signer !== undefined && signer !== t.owner) return NO('NotTabOwner');   // A2-02/A2-03: signed and paid by the tab owner
    if (!mintOk || accountOwner !== t.owner || BigInt(whole) < this.p.holderMin) return NO('NotHolder');
    const h = this.holders.get(t.owner) ?? { day: -1, used: 0n, created: true };
    const fresh = !this.holders.has(t.owner);
    h.tab = id; h.until = this.slot + this.p.exemptSlots; this.holders.set(t.owner, h);
    return { ok: true, fresh };
  }
  closeHolder(owner, byAdmin = false) {
    if (!this.holders.has(owner)) return NO('UnknownHolder');
    if (byAdmin && !this.closing) return NO('NotTabOwner');
    this.holders.delete(owner); return { ok: true };
  }
  /** settle with exempt calls: m = { paid, exempt, tin, tout } cumulative; holderOf = the owner whose Holder is passed (or null).
   *  CONTRACT §8 (A2-02/03): exempt calls are admitted while the owner's Holder points at this tab and was refreshed within a day, up to
   *  the owner's daily quota (clamped); the rest are dropped (exempt_dropped) and never block the paid part or the meter. */
  settleX(notaryPub, id, m, generation = null, holderOf = null) {
    const n = this.notary(notaryPub);
    if (!this.maySettle(n)) return NO('NotaryState');
    const t = this.tabs.get(id);
    if (!t || t.closed) return NO('TabClosed');
    if (generation !== null && BigInt(generation) !== BigInt(t.generation)) return NO('WrongGeneration');
    if (n.grade < t.minGrade) return NO('GradeTooLow');
    const k = this.hex(notaryPub);
    if (!t.meters.has(k) && t.meters.size >= 4) return NO('TooManyNotaries');
    t.tokens ||= new Map(); t.exempts ||= new Map(); t.res ||= new Map();
    const done = t.meters.get(k) ?? 0n, tk = t.tokens.get(k) ?? { tin: 0n, tout: 0n }, ex0 = t.exempts.get(k) ?? 0n, rs = t.res.get(k) ?? { reserved: 0n, charged: 0n };
    const paid = BigInt(m.paid), ex = BigInt(m.exempt), tin = BigInt(m.tin), tout = BigInt(m.tout);
    if (paid < done || ex < ex0 || tin < tk.tin || tout < tk.tout) return NO('MeterBackwards');
    const dEx = ex - ex0;
    const day = Math.floor(this.slot / this.p.daySlots);
    let h = null, admitted = 0n;
    if (dEx > 0n && holderOf !== null) {
      const hh = this.holders.get(holderOf);
      if (hh && holderOf === t.owner && hh.tab === id && hh.until + this.p.daySlots >= this.slot) {
        h = hh; const used = h.day === day ? h.used : 0n;
        admitted = min(dEx, BigInt(this.p.exemptQuota) > used ? BigInt(this.p.exemptQuota) - used : 0n);
      }
    }
    const fee = min(t.fee, this.p.feePerCall);
    const spent = t.day === day ? t.daySpent : 0n;
    let room = min(t.balance, t.dailyCap - spent < 0n ? 0n : t.dailyCap - spent, this.p.maxSettle);
    if (this.p.reservations) room = min(room, rs.reserved - rs.charged);   // A2-04: never more than this notary's unspent reservation
    const calls = fee === 0n ? paid - done : min(paid - done, room / fee);
    if (calls === 0n && dEx === 0n && tin === tk.tin && tout === tk.tout) return NO('NothingToSettle');
    if (h) { if (h.day !== day) { h.day = day; h.used = 0n; } h.used += admitted; }
    this.exemptAdmitted = (this.exemptAdmitted ?? 0n) + admitted; this.exemptDropped = (this.exemptDropped ?? 0n) + (dEx - admitted);
    t.exempts.set(k, ex);
    const delta = calls * fee;
    t.meters.set(k, done + calls); t.tokens.set(k, { tin, tout }); rs.charged += delta; t.res.set(k, rs);
    t.day = day; t.daySpent = spent + delta; t.settled += delta; t.balance -= delta;
    const s = { ops: delta * this.p.split.ops / 10_000n, witness: delta * this.p.split.witness / 10_000n, fidelity: delta * this.p.split.fidelity / 10_000n };
    s.treasury = delta - s.ops - s.witness - s.fidelity;
    if (n.status === 'retired') { s.treasury += s.witness; s.witness = 0n; }   // A2-07: a retired notary's witness share to the treasury
    const toBond = min(s.ops, this.p.bondTarget > n.bond ? this.p.bondTarget - n.bond : 0n);
    n.bond += toBond; this.bonds.notary += toBond; n.income += s.ops - toBond; this.pool.ops += s.ops - toBond;
    this.pool.witness += s.witness; this.pool.fidelity += s.fidelity; this.pool.treasury += s.treasury;
    n.witnessAccrued += s.witness;
    this.settles.push({ tab: id, delta, calls, exempt: admitted, dropped: dEx - admitted, day, slot: this.slot, split: s });
    return { ok: true, delta, calls, exempt: admitted, dropped: dEx - admitted, toBond, split: s };
  }
  /** CONTRACT §8 (A2-04/A2-16): the notary's signed cumulative reservation of the tab's deposit, from what no other notary holds unspent */
  reserve(notaryPub, id, reserved, generation = null) {
    const n = this.notary(notaryPub);
    if (!n || n.status !== 'active' || !n.wasActive) return NO('NotaryState');
    const t = this.tabs.get(id);
    if (!t || t.closed) return NO('TabClosed');
    if (generation !== null && BigInt(generation) !== BigInt(t.generation)) return NO('WrongGeneration');
    if (n.grade < t.minGrade) return NO('GradeTooLow');
    if (t.closeAt !== null) return NO('TabClosing');
    const k = this.hex(notaryPub);
    if (!t.meters.has(k) && t.meters.size >= 4) return NO('TooManyNotaries');
    t.res ||= new Map();
    const rs = t.res.get(k) ?? { reserved: 0n, charged: 0n }; reserved = BigInt(reserved);
    if (reserved < rs.reserved) return NO('MeterBackwards');
    const added = reserved - rs.reserved;
    if (added === 0n) return NO('NothingToSettle');
    let held = 0n; for (const r of t.res.values()) held += r.reserved - r.charged;
    if (added > (t.balance > held ? t.balance - held : 0n)) return NO('NoAllowance');
    rs.reserved = reserved; t.res.set(k, rs); if (!t.meters.has(k)) t.meters.set(k, 0n);
    return { ok: true, added };
  }
  unspent(id, notaryPub) { const r = this.tabs.get(id)?.res?.get(this.hex(notaryPub)); return r ? r.reserved - r.charged : 0n; }
  /** CONTRACT §2 (A2-05): permissionless; frees a tab's meter slot of a faulted notary, or of a retired one after the settle window;
   *  its unspent reservation is released (CONTRACT §8) */
  freeMeter(notaryPub, id) {
    const n = this.notary(notaryPub);
    if (!n || !(n.status === 'faulted' || (n.status === 'retired' && this.slot > n.retiredSlot + this.p.retireSettleSlots))) return NO('NotaryState');
    const t = this.tabs.get(id);
    if (!t || t.closed) return NO('TabClosed');
    const k = this.hex(notaryPub);
    if (!t.meters.has(k)) return NO('NothingToMove');
    for (const m of [t.meters, t.tokens, t.exempts, t.res]) m?.delete(k);
    return { ok: true };
  }
  settle(notaryPub, id, paidCumulative, generation = null, tokens = null) {
    const t = this.tabs.get(id), k = this.hex(notaryPub);
    const tk = t?.tokens?.get(k) ?? { tin: 0n, tout: 0n };
    return this.settleX(notaryPub, id, { paid: paidCumulative, exempt: t?.exempts?.get(k) ?? 0n, tin: tokens ? tokens.tin : tk.tin, tout: tokens ? tokens.tout : tk.tout }, generation, null);
  }
  closeTab(id) {
    const t = this.tabs.get(id);
    if (this.closing && t && !t.closed) { t.closeAt = this.slot; }
    const r = super.closeTab(id);
    if (r.ok) this.ledger.closedToOwners += r.amount;
    return r;
  }

  /* ------------------------------------------------ wind-down (LAUNCH "Closing", SPEC §14.11) */
  closeBegin() { this.closing = true; this.paused = 3; return { ok: true }; }
  postBatch(pub, b) { if (this.closing) return NO('Closing'); return super.postBatch(pub, b); }
  closeNotary(pub) {
    const n = this.notary(pub);
    if (!this.closing) return NO('NotClosing');
    if (!n || n.closed) return NO('UnknownNotary');
    const amt = n.bond + n.income;
    this.bonds.notary -= n.bond; this.pool.ops -= n.income; this.ext.refunds += amt; this.ledger.closedToOps += amt;
    n.bond = 0n; n.income = 0n; n.closed = true;
    return { ok: true, amount: amt };
  }
  closeEpoch(pub, e) {
    const n = this.notary(pub);
    if (!this.closing) return NO('NotClosing');
    if (!n?.epochs.has(BigInt(e))) return NO('UnknownEpoch');
    n.epochs.get(BigInt(e)).closed = true; return { ok: true };
  }
  closeMeasurement(digest) {
    if (!this.closing) return NO('NotClosing');
    const k = this.hex(digest);
    if (!this.measurements.has(k)) return NO('UnknownMeasurement');
    this.measurements.get(k).closed = true; return { ok: true };
  }
  /** what is left in the pools (the Fidelity Fund included, SPEC §14.11) goes to the dev; nothing may remain open */
  closeConfig() {
    if (!this.closing) return NO('NotClosing');
    const open = [...this.tabs.values()].some(t => !t.closed) || [...this.witnesses.values()].some(w => !w.closed) || this.holders.size > 0 ||
      [...this.notaries.values()].some(n => !n.closed || [...n.epochs.values()].some(e => !e.closed)) || [...this.measurements.values()].some(m => !m.closed);
    if (open) return NO('StillLive');
    const amt = this.pool.witness + this.pool.fidelity + this.pool.treasury;
    // the witness pool still holds the notaries' accruals and unpaid batch budgets: nobody is owed them once every witness closed
    for (const n of this.notaries.values()) { n.witnessAccrued = 0n; for (const b of n.batches.values()) if (b.budget !== undefined) b.paid = b.budget; }
    this.pool.witness = 0n; this.pool.fidelity = 0n; this.pool.treasury = 0n;
    this.ext.treasuryOut += amt; this.ledger.poolsToDev += amt; this.configClosed = true;
    return { ok: true, amount: amt };
  }
  invariants() {
    const bad = super.invariants();
    for (const w of this.witnesses.values()) if (w.closed && (w.bond || w.earned)) bad.push('W closed witness keeps bond or earnings');
    for (const n of this.notaries.values()) {
      if (n.status === 'proposed' && (n.bond || n.income || n.nextSeq)) bad.push('N a proposed notary holds money or batches');
      if (n.status !== 'active' && n.status !== 'faulted' && n.batches.size && n.status === 'proposed') bad.push('N batches from a never-active notary');
    }
    for (const t of this.tabs.values()) {
      if (t.closed || !t.res) continue;
      let held = 0n; for (const r of t.res.values()) { held += r.reserved - r.charged; if (r.charged > r.reserved && this.p.reservations) bad.push(`R2 tab ${t.id}: a notary charged ${r.charged} > reserved ${r.reserved}`); }
      if (this.p.reservations && held > t.balance) bad.push(`R1 tab ${t.id}: unspent reservations ${held} > balance ${t.balance}`);
      if (t.meters.size > 4) bad.push(`R3 tab ${t.id}: ${t.meters.size} meter slots`);
    }
    for (const n of this.notaries.values()) if (n.status === 'retired' && n.witnessAccrued !== 0n) bad.push('A2-07 a retired notary keeps a witness accrual');
    if (this.configClosed) {
      let tabs = 0n; for (const t of this.tabs.values()) tabs += t.balance;
      const held = this.pool.ops + this.pool.witness + this.pool.fidelity + this.pool.treasury + this.bonds.notary + this.bonds.witness + tabs;
      if (held !== 0n) bad.push(`Z after close_config the program still holds ${held} lamports above rent in the model`);
    }
    return bad;
  }
}
