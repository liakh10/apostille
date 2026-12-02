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
// Paid: fee = min(Tab.fee, config fee); a call is accepted only while the unsettled calls (ours, plus this one) fit both the deposit
// left and the daily cap left, so every call the meter books can be settled.
import fs from 'node:fs';
import path from 'node:path';
import { fromB64u, b58encode, b58decode } from './b58.mjs';
import { tabMessage, verify, sha256, ZERO32, TAG_METER } from './receipt.mjs';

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
  constructor(file) { this.file = file; }
  async get(tabB58) {
    let all = {};
    try { all = JSON.parse(fs.readFileSync(this.file, 'utf8')); } catch { return null; }
    const t = all[tabB58];
    if (!t) return null;
    const B = v => BigInt(v ?? 0);
    return {
      owner: t.owner ? b58decode(t.owner) : Buffer.alloc(32), sessionKeyHash: Buffer.from(t.session_key_hash, 'hex'), deposit: B(t.deposit), settled: B(t.settled),
      fee: B(t.fee ?? 50_000), dailyCap: B(t.daily_cap), day: B(t.day), spentToday: B(t.spent_today), minGrade: Number(t.min_grade || 0),
      closeAt: B(t.close_at), openedSlot: B(t.opened_slot ?? 1), meters: (t.meters || []).map(m => ({ notary: m.notary, paid: B(m.paid), exempt: B(m.exempt), tokensIn: B(m.tokens_in), tokensOut: B(m.tokens_out) })),
      holder: t.holder ? { tab: b58decode(tabB58), untilSlot: B(t.holder.until_slot), day: B(t.holder.day), usedToday: Number(t.holder.used_today || 0) } : null,
    };
  }
}

const GRADE_NUM = { B: 0, A: 1, 'A+': 2 };

export class Meter {
  /**
   * @param notary  { pub, programId, grade, sign } (signs settle messages)
   * @param notaryIndex  the Notary account's index (its meter slot on a Tab is index + 1); null when not registered yet
   */
  constructor({ dir, tabs, notary, notaryIndex = null, configFee = 50_000n, exemptQuota = 2000, daySlots = DAY_SLOTS, maxUnsettled = 4000 } = {}) {
    if (!notary?.programId) throw Error('meter: notary with program id needed (tab tokens and settle messages sign it)');
    this.dir = dir; this.tabs = tabs; this.notary = notary; this.notaryIndex = notaryIndex;
    this.configFee = BigInt(configFee); this.exemptQuota = exemptQuota; this.daySlots = BigInt(daySlots); this.maxUnsettled = BigInt(maxUnsettled);
    this.state = new Map();
    fs.mkdirSync(dir, { recursive: true });
  }

  fresh(generation) { return { generation, paid: 0n, exempt: 0n, tokensIn: 0n, tokensOut: 0n, chain: ZERO32, calls: 0, day: -1n, exemptToday: 0, reservedPaid: 0n, reservedExempt: 0 }; }
  load(tabB58, generation) {
    let s = this.state.get(tabB58);
    if (!s) {
      try {
        const j = JSON.parse(fs.readFileSync(path.join(this.dir, tabB58 + '.json'), 'utf8'));
        s = { ...this.fresh(BigInt(j.generation)), paid: BigInt(j.paid_calls), exempt: BigInt(j.exempt_calls), tokensIn: BigInt(j.tokens_in), tokensOut: BigInt(j.tokens_out), chain: Buffer.from(j.meter_root, 'hex'), calls: j.calls, day: BigInt(j.day), exemptToday: j.exempt_today };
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

  /** Before the upstream call: check the token and the tab; reserve the call. Returns a ticket for charge()/release(). */
  async authorize(token, slot) {
    const t = parseTabToken(token, this.notary.programId, this.notary.domain);
    slot = BigInt(slot);
    if (t.expiresSlot < slot) throw new MeterError(401, 'tab_token_expired', 'tab token expired');
    const tabB58 = b58encode(t.tab);
    let tab;
    try { tab = await this.tabs.get(tabB58); } catch { throw new MeterError(503, 'tab_read', 'tab could not be read'); }
    if (!tab) throw new MeterError(402, 'tab_unknown', 'no such tab');
    if (!sha256(t.sessionPub).equals(tab.sessionKeyHash)) throw new MeterError(401, 'tab_session', 'session key is not the tab session key');
    if (tab.closeAt !== 0n) throw new MeterError(402, 'tab_closing', 'tab is closing');
    if ((GRADE_NUM[this.notary.grade] ?? 0) < tab.minGrade) throw new MeterError(402, 'tab_grade', `tab requires grade ${['B', 'A', 'A+'][tab.minGrade]} notaries`);
    if (this.notaryIndex === null && this.tabs.notaryIndex) this.notaryIndex = await this.tabs.notaryIndex(this.notary.pub).catch(() => null);
    let mine = null;
    if (this.notaryIndex !== null) {
      const tag = this.notaryIndex + 1;
      mine = tab.meters.find(m => m.notary === tag) || null;
      // audit A2-04: one notary per tab. Each notary only knows its own unsettled calls, so two notaries could each admit the whole
      // deposit; a tab whose meter already names another notary is refused here until that slot is freed (retired or faulted notary,
      // program `free_meter`). A2-05: no free slot at all, no paid call (it could never be settled).
      if (tab.meters.some(m => m.notary !== 0 && m.notary !== tag)) throw new MeterError(402, 'tab_other_notary', 'this tab is metered by another notary: use that notary or open a new tab');
      if (!mine && !tab.meters.some(m => m.notary === 0)) throw new MeterError(402, 'tab_meter_full', 'this tab has no free meter slot');
    }
    const s = this.load(tabB58, tab.openedSlot);
    const day = slot / this.daySlots;
    if (s.day !== day) { s.day = day; s.exemptToday = 0; }
    const h = tab.holder;
    const usedOnChain = h && h.day === day ? h.usedToday : 0;
    const exempt = !!h && h.untilSlot + this.daySlots >= slot && usedOnChain + s.exemptToday + s.reservedExempt < this.exemptQuota;
    if (exempt) { s.reservedExempt++; return { tab: t.tab, tabB58, exempt: true, settled: false, generation: s.generation }; }
    const fee = tab.fee < this.configFee ? tab.fee : this.configFee;
    const unsettled = s.paid - (mine ? mine.paid : 0n) + s.reservedPaid + 1n;
    const left = tab.deposit - tab.settled;
    const capLeft = tab.dailyCap - (tab.day === day ? tab.spentToday : 0n);
    // A2-14 with the verifier's settler: a tab nobody settles stops being served long before its deposit runs out of meaning
    if (unsettled > this.maxUnsettled) throw new MeterError(402, 'unsettled', `tab has over ${this.maxUnsettled} unsettled calls: settle first`);
    if (unsettled * fee > left) throw new MeterError(402, 'tab_empty', 'tab deposit cannot cover the fee');
    if (unsettled * fee > capLeft) throw new MeterError(402, 'tab_daily_cap', 'tab daily cap reached');
    s.reservedPaid++;
    return { tab: t.tab, tabB58, exempt: false, settled: false, generation: s.generation };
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
