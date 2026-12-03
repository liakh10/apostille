// Tabs and the meter (CONTRACT §8, gateway half). A caller authenticates with a tab token signed by the tab's session key:
//   token = base64url(tab32 || session_pubkey32 || u64 expires_slot || sig64),
//   sig   = ed25519(session_key, "APOSTILLE-TAB-2" || program_id || domain || tab || session_pubkey || u64 expires_slot)   (AP-17, A2-09),
// accepted when sha256(session_pubkey) equals Tab.session_key_hash, the token has not expired (in slots), the tab is open, this notary's
// grade reaches Tab.min_grade, and the tab can pay.
// The meter keeps, per tab and generation (Tab.opened_slot), the cumulative counts the program's `settle` applies:
//   paid_calls, exempt_calls, tokens_in, tokens_out, meter_root,
// where meter_root chains every leaf of the tab: m_0 = 32 zero bytes, m_n = sha256("APOSTILLE-METER-1" || m_{n-1} || leaf). The notary
// signs settle msg = "APOSTILLE-SETTLE-2" || program_id || domain || tab || u64 generation || u64 paid || u64 exempt || u64 in || u64 out ||
// meter_root (186 B, program's bytes); any payer submits it (GET /meter/:tab). Anyone recounts a tab from the log: every leaf carries
// its tab and its exempt flag.
// Exemption: the owner's Holder points at this tab and is fresh (until_slot + day_slots >= slot) and the day's quota is not used up.
// Paid (audit A2-04/A2-16, program b1af25d): fee = min(Tab.fee, config fee). A notary admits paid calls only inside what it has
// RESERVED of the tab's deposit on chain: Tab.meters[this notary].reserved - charged (its unspent reservation) must cover every
// unsettled call of this notary plus this one. The notary signs its cumulative reservation
//   reserve msg = "APOSTILLE-RESERVE-1" || program_id || domain || tab || u64 generation || u64 reserved        (131 B, program's bytes)
// and any payer submits `reserve` with it (GET /reserve with the tab token; also offered in GET /meter/:tab once the tab is known here).
// The program takes a reservation only from the deposit no other notary holds unspent, so several notaries serve one tab, each inside
// its own part, and no call is admitted that cannot be settled. No free meter slot for this notary: no call (A2-05).
// The program also takes the tab's daily cap at `reserve` (A2-19) and lets one notary hold at most 500 calls' worth unspent (FZ-17).
// The gateway asks in small steps (a quarter of the free calls, at most APOSTILLE_RESERVE_CALLS: a small tab is never taken whole by
// one notary, A2-16) and never for more than `maxReserved` below. fee_per_call, day_slots and exempt_quota come from the Config account.
import fs from 'node:fs';
import path from 'node:path';
import { fromB64u, b58encode, b58decode } from './b58.mjs';
import { tabMessage, reserveMessage, verify, sha256, ZERO32, TAG_METER } from './receipt.mjs';

export const DAY_SLOTS = 216_000n;
export { settleMessage, TAG_SETTLE } from './receipt.mjs';
import { settleMessage } from './receipt.mjs';
export const meterStep = (prev, leaf) => sha256(TAG_METER, Buffer.from(prev), Buffer.from(leaf));

export class MeterError extends Error {
  constructor(status, code, msg) { super(msg); this.status = status; this.code = code; }
}

export function parseTabToken(token, programId, domain) {
  let b;
  try { b = fromB64u(String(token).trim()); } catch { throw new MeterError(401, 'tab_token', 'tab token is not base64url'); }
  if (b.length !== 136) throw new MeterError(401, 'tab_token', 'tab token must be 136 bytes');
  const tab = b.subarray(0, 32), sessionPub = b.subarray(32, 64), expires = b.readBigUInt64LE(64), sig = b.subarray(72, 136);
  if (!verify(sessionPub, tabMessage(programId, domain, tab, sessionPub, expires), sig)) throw new MeterError(401, 'tab_token', 'tab token signature is invalid');
  return { tab: Buffer.from(tab), sessionPub: Buffer.from(sessionPub), expiresSlot: expires };
}

/** Lab tab source: a JSON file { "<tab b58>": { session_key_hash, deposit, settled, fee, daily_cap, opened_slot, min_grade?, close_at?,
 *  spent_today?, day?, meters?: [...], holder?: { until_slot, day, used_today } } } in the decoded shape of the chain accounts. */
export class FileTabSource {
  /** `notaryIndex`: the index this lab notary plays (there is no Notary account to read it from). A file entry without `meters` is a
   *  lab tab reserved for this notary up to its deposit and daily cap (no program runs in file mode to take reservations); with
   *  `meters` it is taken as given. */
  constructor(file, { notaryIndex = 0 } = {}) { this.file = file; this.idx = notaryIndex; }
  async notaryIndex() { return this.idx; }
  async get(tabB58) {
    let all = {};
    try { all = JSON.parse(fs.readFileSync(this.file, 'utf8')); } catch { return null; }
    const t = all[tabB58];
    if (!t) return null;
    const B = v => BigInt(v ?? 0);
    // a lab tab without `meters`: what the program would allow this notary today is taken as already reserved
    let lab = B(t.deposit) - B(t.settled);
    if (B(t.daily_cap) < lab) lab = B(t.daily_cap);
    const meters = t.meters
      ? t.meters.map(m => ({ notary: m.notary, paid: B(m.paid), exempt: B(m.exempt), tokensIn: B(m.tokens_in), tokensOut: B(m.tokens_out), reserved: B(m.reserved), charged: B(m.charged) }))
      : [{ notary: this.idx + 1, paid: 0n, exempt: 0n, tokensIn: 0n, tokensOut: 0n, reserved: B(t.settled) + lab, charged: B(t.settled) }];
    return {
      owner: t.owner ? b58decode(t.owner) : Buffer.alloc(32), sessionKeyHash: Buffer.from(t.session_key_hash, 'hex'), deposit: B(t.deposit), settled: B(t.settled),
      fee: B(t.fee ?? 50_000), dailyCap: B(t.daily_cap), day: B(t.day), spentToday: t.meters || t.spent_today !== undefined ? B(t.spent_today) : lab, minGrade: Number(t.min_grade || 0),
      closeAt: B(t.close_at), openedSlot: B(t.opened_slot ?? 1), meters,
      holder: t.holder ? { tab: b58decode(tabB58), untilSlot: B(t.holder.until_slot), day: B(t.holder.day), usedToday: Number(t.holder.used_today || 0) } : null,
    };
  }
}

/** FZ-17: a notary's unspent reservation is at most this many calls' worth (program state.rs RESERVE_MAX_CALLS). */
export const RESERVE_MAX_CALLS = 500n;
/**
 * The largest cumulative reservation the program's `reserve` accepts for a meter slot (`mine`, or null for a fresh slot) on day
 * `day` (= slot / day_slots), with fee = min(Tab.fee, config fee_per_call). reserve(R), add = R - reserved, lands iff add > 0 and
 *   add <= deposit - settled - sum of every meter's unspent (reserved - charged)        (A2-04)
 *   add <= daily_cap - spent_today, spent_today = 0 on a new day                           (A2-19: the cap is taken at reserve)
 *   (reserved - charged) + add <= RESERVE_MAX_CALLS * fee                                  (FZ-17)
 * => max_reserved = reserved + min of the three (never below reserved). Shared vectors: gateway/test/vectors/reserve-rule.json and
 * program/test/vectors.json `reserve_rule`.
 */
export function maxReserved(tab, mine, { fee, day }) {
  const pos = x => (x > 0n ? x : 0n);
  let held = 0n;
  for (const m of tab.meters) if (m.reserved > m.charged) held += m.reserved - m.charged;
  const r = mine ? mine.reserved : 0n, c = mine ? mine.charged : 0n;
  const free = pos(tab.deposit - tab.settled - held);
  const capLeft = pos(tab.dailyCap - (tab.day === day ? tab.spentToday : 0n));
  const shareLeft = pos(RESERVE_MAX_CALLS * fee - pos(r - c));
  let add = free;
  if (capLeft < add) add = capLeft;
  if (shareLeft < add) add = shareLeft;
  return r + add;
}

const GRADE_NUM = { B: 0, A: 1, 'A+': 2 };

export class Meter {
  /**
   * @param notary  { pub, programId, grade, sign } (signs settle messages)
   * @param notaryIndex  the Notary account's index (its meter slot on a Tab is index + 1); null = ask the tab source
   * @param reserveCalls  how many calls' worth of deposit one reservation step asks for; @param reserveLowCalls  ask again below this
   */
  constructor({ dir, tabs, notary, notaryIndex = null, configFee = 50_000n, exemptQuota = 2000, daySlots = DAY_SLOTS, maxUnsettled = 4000, reserveCalls = 200, reserveLowCalls = 50 } = {}) {
    if (!notary?.programId) throw Error('meter: notary with program id needed (tab tokens and settle messages sign it)');
    this.dir = dir; this.tabs = tabs; this.notary = notary; this.notaryIndex = notaryIndex; this.fixedIndex = notaryIndex !== null;
    this.configFee = BigInt(configFee); this.exemptQuota = exemptQuota; this.daySlots = BigInt(daySlots); this.maxUnsettled = BigInt(maxUnsettled);
    this.reserveCalls = BigInt(reserveCalls); this.reserveLowCalls = BigInt(reserveLowCalls);
    this.state = new Map();
    fs.mkdirSync(dir, { recursive: true });
  }

  fresh(generation) { return { generation, paid: 0n, exempt: 0n, tokensIn: 0n, tokensOut: 0n, chain: ZERO32, calls: 0, day: -1n, exemptToday: 0, reservedPaid: 0n, reservedExempt: 0, known: false }; }
  load(tabB58, generation) {
    let s = this.state.get(tabB58);
    if (!s) {
      try {
        const j = JSON.parse(fs.readFileSync(path.join(this.dir, tabB58 + '.json'), 'utf8'));
        s = { ...this.fresh(BigInt(j.generation)), paid: BigInt(j.paid_calls), exempt: BigInt(j.exempt_calls), tokensIn: BigInt(j.tokens_in), tokensOut: BigInt(j.tokens_out), chain: Buffer.from(j.meter_root, 'hex'), calls: j.calls, day: BigInt(j.day), exemptToday: j.exempt_today, known: true };
      } catch { s = this.fresh(generation ?? 0n); }
      this.state.set(tabB58, s);
    }
    if (generation !== undefined && s.generation !== generation) { s = this.fresh(generation); this.state.set(tabB58, s); } // reopened tab (AP-12)
    return s;
  }
  save(tabB58, s) {
    const f = path.join(this.dir, tabB58 + '.json');
    fs.writeFileSync(f + '.tmp', JSON.stringify({ tab: tabB58, ...this.counts(s), calls: s.calls, day: String(s.day), exempt_today: s.exemptToday }) + '\n');
    fs.renameSync(f + '.tmp', f);
  }
  counts(s) {
    return { generation: String(s.generation), paid_calls: String(s.paid), exempt_calls: String(s.exempt), tokens_in: String(s.tokensIn), tokens_out: String(s.tokensOut), meter_root: Buffer.from(s.chain).toString('hex') };
  }

  /** The checks every tab request passes: token, tab, session key, open, grade, an active notary with a meter slot it can use. */
  async check(token, slot, { fresh = false } = {}) {
    const t = parseTabToken(token, this.notary.programId, this.notary.domain);
    slot = BigInt(slot);
    if (t.expiresSlot < slot) throw new MeterError(401, 'tab_token_expired', 'tab token expired');
    const tabB58 = b58encode(t.tab);
    await this.syncParams();
    let tab;
    try { tab = await this.tabs.get(tabB58, { fresh }); } catch { throw new MeterError(503, 'tab_read', 'tab could not be read'); }
    if (!tab) throw new MeterError(402, 'tab_unknown', 'no such tab');
    if (!sha256(t.sessionPub).equals(tab.sessionKeyHash)) throw new MeterError(401, 'tab_session', 'session key is not the tab session key');
    if (tab.closeAt !== 0n) throw new MeterError(402, 'tab_closing', 'tab is closing');
    if ((GRADE_NUM[this.notary.grade] ?? 0) < tab.minGrade) throw new MeterError(402, 'tab_grade', `tab requires grade ${['B', 'A', 'A+'][tab.minGrade]} notaries`);
    // audit A2-24: asked every time (the source re-reads the Notary account every few seconds): a faulted or retired notary stops here
    if (!this.fixedIndex && this.tabs.notaryIndex) this.notaryIndex = await this.tabs.notaryIndex(this.notary.pub).catch(() => null);
    if (this.notaryIndex === null) throw new MeterError(503, 'notary_inactive', 'this notary is not active on chain: it can reserve and settle nothing, so it admits no tab call');
    const mine = this.mine(tab);
    // A2-05: no slot of ours and no empty one: a reserve or a settle of this notary could never land
    if (!mine && !tab.meters.some(m => m.notary === 0) && tab.meters.length >= 4) throw new MeterError(402, 'tab_meter_full', 'this tab has no free meter slot');
    return { t, tabB58, tab, mine, slot, day: slot / this.daySlots };
  }
  /** A meter that lost its file (new disk, same Grade B key) continues from the chain's cumulative counts, never below them:
   *  a settle message that went backwards would be refused for good (MeterBackwards). */
  adopt(s, mine) {
    if (!mine) return;
    if (s.paid < mine.paid) s.paid = mine.paid;
    if (s.exempt < mine.exempt) s.exempt = mine.exempt;
    if (s.tokensIn < mine.tokensIn) s.tokensIn = mine.tokensIn;
    if (s.tokensOut < mine.tokensOut) s.tokensOut = mine.tokensOut;
  }
  mine(tab) { const tag = this.notaryIndex + 1; return tab.meters.find(m => m.notary === tag) || null; }
  feeOf(tab) { return tab.fee < this.configFee ? tab.fee : this.configFee; }
  /** The program's live fee_per_call, day_slots and exempt_quota (chain source); the constructor's values in file mode. */
  async syncParams() {
    if (!this.tabs.params) return;
    try { const p = await this.tabs.params(); this.configFee = p.feePerCall; this.daySlots = p.daySlots; this.exemptQuota = p.exemptQuota; }
    catch { throw new MeterError(503, 'tab_read', 'the program config could not be read'); }
  }
  /** Lamports of this notary's unspent on-chain reservation not yet taken by its unsettled or in-flight calls. */
  room(tab, s, mine, fee) {
    const unspent = mine ? mine.reserved - mine.charged : 0n;
    let unsettled = s.paid - (mine ? mine.paid : 0n);
    if (unsettled < 0n) unsettled = 0n;
    return unspent - (unsettled + s.reservedPaid) * fee;
  }
  /** Lamports of the deposit no notary holds unspent (what a new reservation can take). */
  free(tab) {
    let held = 0n;
    for (const m of tab.meters) if (m.reserved > m.charged) held += m.reserved - m.charged;
    const f = tab.deposit - tab.settled - held;
    return f > 0n ? f : 0n;
  }
  /** One reservation step in calls (audit A2-16 residual): a quarter of what is free, at most `reserveCalls`, at least one call. */
  stepCalls(tab, fee) {
    let n = this.free(tab) / fee / 4n;
    if (n > this.reserveCalls) n = this.reserveCalls;
    return n < 1n ? 1n : n;
  }
  /** Lamports this notary could add to its reservation now, in whole calls (0 when the program would refuse any). */
  reservable(tab, mine, fee, day) {
    const add = maxReserved(tab, mine, { fee, day }) - (mine ? mine.reserved : 0n);
    return add > 0n ? add / fee * fee : 0n;
  }

  /** Before the upstream call: check the token and the tab; reserve the call. Returns a ticket for charge()/release(). */
  async authorize(token, slot) {
    let { t, tabB58, tab, mine, slot: sl, day } = await this.check(token, slot);
    const s = this.load(tabB58, tab.openedSlot);
    s.known = true;
    this.adopt(s, mine);
    if (s.day !== day) { s.day = day; s.exemptToday = 0; }
    const h = tab.holder;
    const usedOnChain = h && h.day === day ? h.usedToday : 0;
    const exempt = !!h && h.untilSlot + this.daySlots >= sl && usedOnChain + s.exemptToday + s.reservedExempt < this.exemptQuota;
    if (exempt) { s.reservedExempt++; return { tab: t.tab, tabB58, exempt: true, settled: false, generation: s.generation }; }
    const fee = this.feeOf(tab);
    if (fee > 0n) {
      if (this.room(tab, s, mine, fee) < fee) {
        // the reservation may just have landed: one fresh read before refusing
        ({ tab, mine } = await this.check(token, slot, { fresh: true }));
      }
      const unsettled = s.paid - (mine ? mine.paid : 0n) + s.reservedPaid + 1n;
      if (this.room(tab, s, mine, fee) < fee) {
        if (this.reservable(tab, mine, fee, day) >= fee) throw new MeterError(402, 'tab_reserve', 'this notary holds no unspent reservation on the tab: GET /reserve with the tab token and submit `reserve`');
        if (this.free(tab) < fee) throw new MeterError(402, 'tab_empty', 'the tab deposit is used up or held by other notaries');
        if (tab.dailyCap - (tab.day === day ? tab.spentToday : 0n) < fee) throw new MeterError(402, 'tab_daily_cap', 'tab daily cap reached: nothing more can be reserved today');
        throw new MeterError(402, 'unsettled', 'this notary already holds the most one notary may reserve of a tab, all of it taken by unsettled calls: settle first');
      }
      // A2-14 with the verifier's settler: a tab nobody settles stops being served
      if (unsettled > this.maxUnsettled) throw new MeterError(402, 'unsettled', `tab has over ${this.maxUnsettled} unsettled calls: settle first`);
    }
    s.reservedPaid++;
    return { tab: t.tab, tabB58, exempt: false, settled: false, generation: s.generation };
  }

  /**
   * The reservation this notary would like on a tab now, signed: null when it holds enough, the tab has nothing free, or the fee is 0.
   * Cumulative, so signing it twice or replaying an old one moves nothing.
   */
  offer(tabB58, tab, day) {
    if (this.notaryIndex === null || tab.closeAt !== 0n) return null;
    const fee = this.feeOf(tab);
    if (fee === 0n) return null;
    const s = this.load(tabB58, tab.openedSlot);
    const mine = this.mine(tab);
    const room = this.room(tab, s, mine, fee);
    const step = this.stepCalls(tab, fee);
    let low = step / 2n < this.reserveLowCalls ? step / 2n : this.reserveLowCalls;
    if (low < 1n) low = 1n;
    if (room >= low * fee) return null;
    const most = this.reservable(tab, mine, fee, day); // what the program would accept (free deposit, daily cap, FZ-17), whole calls
    let add = step * fee + (room < 0n ? -room : 0n);
    if (add > most) add = most;
    if (add < fee) return null;
    const reserved = (mine ? mine.reserved : 0n) + add;
    const msg = reserveMessage({ programId: this.notary.programId, domain: this.notary.domain, tab: b58decode(tabB58), generation: tab.openedSlot, reserved });
    return {
      tab: tabB58, notary: b58encode(this.notary.pub), generation: String(tab.openedSlot), reserved: String(reserved), added: String(add),
      held: String(mine ? mine.reserved - mine.charged : 0n), free: String(this.free(tab)), reserve_msg: msg.toString('hex'), reserve_sig: this.notary.sign(msg).toString('hex'),
    };
  }
  /** GET /reserve: the holder of a valid tab token asks for this notary's reservation message (fresh read of the tab). */
  async reserveFor(token, slot) {
    const { tabB58, tab, day } = await this.check(token, slot, { fresh: true });
    this.load(tabB58, tab.openedSlot).known = true;
    const mine = this.mine(tab);
    const o = this.offer(tabB58, tab, day);
    return { tab: tabB58, notary: b58encode(this.notary.pub), needed: !!o, held: String(mine ? mine.reserved - mine.charged : 0n), free: String(this.free(tab)), ...(o || {}) };
  }
  /** GET /meter/:tab also carries the offer for tabs this gateway has served (the settler cranks top-ups with its settles). */
  async offerKnown(tabB58, slot = 0n) {
    const s = this.state.get(tabB58);
    if (!s || !s.known) return null;
    try { await this.syncParams(); const tab = await this.tabs.get(tabB58); return tab ? this.offer(tabB58, tab, BigInt(slot) / this.daySlots) : null; } catch { return null; }
  }

  release(ticket) {
    if (!ticket || ticket.settled) return;
    ticket.settled = true;
    const s = this.load(ticket.tabB58);
    if (ticket.exempt) s.reservedExempt--; else s.reservedPaid--;
  }
  /** After the leaf is sealed: count the call and chain its leaf. */
  charge(ticket, leaf, usage = { usageIn: 0, usageOut: 0 }) {
    if (!ticket || ticket.settled) return null;
    ticket.settled = true;
    const s = this.load(ticket.tabB58);
    if (ticket.exempt) { s.reservedExempt--; s.exempt++; s.exemptToday++; } else { s.reservedPaid--; s.paid++; }
    s.tokensIn += BigInt(usage.usageIn || 0);
    s.tokensOut += BigInt(usage.usageOut || 0);
    s.chain = meterStep(s.chain, leaf);
    s.calls++;
    this.save(ticket.tabB58, s);
    return this.counts(s);
  }
  /** The signed cumulative meter of a tab: what `settle` applies (any payer submits it with the Ed25519 instruction before it). */
  view(tabB58) {
    const s = this.load(tabB58);
    const msg = settleMessage({ programId: this.notary.programId, domain: this.notary.domain, tab: b58decode(tabB58), generation: s.generation, paid: s.paid, exempt: s.exempt, tokensIn: s.tokensIn, tokensOut: s.tokensOut, meterRoot: s.chain });
    return { tab: tabB58, notary: b58encode(this.notary.pub), ...this.counts(s), calls: s.calls, exempt_today: s.exemptToday, settle_msg: msg.toString('hex'), settle_sig: this.notary.sign(msg).toString('hex') };
  }
}

export const tabFromB58 = s => { const b = b58decode(s); if (b.length !== 32) throw Error('tab: 32 bytes'); return b; };
