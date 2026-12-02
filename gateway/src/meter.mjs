// Tabs and the meter (CONTRACT §8, gateway half). A caller authenticates with a tab token signed by the tab's session key:
//   token = base64url(tab32 || session_pubkey32 || u64 expires_slot || sig64),
//   sig   = ed25519(session_key, "APOSTILLE-TAB-1" || program_id || tab || session_pubkey || expires_slot)   (audit AP-17),
// accepted when sha256(session_pubkey) equals Tab.session_key_hash, the token has not expired (in slots), and the tab can pay.
// Every sealed call of a tab is a leaf that carries the tab; the meter keeps, per tab, the cumulative fee and the chain
//   m_n = sha256("APOSTILLE-METER-1" || m_{n-1} || leaf || u64 fee || u64 cumulative), m_0 = 32 zero bytes,
// which `settle(tab, cumulative, meter_root)` posts. Anyone recounts a tab from the log (every leaf carries its tab and flags).
// Caps: a tab's paid lamports per slot-day (216,000 slots) never pass its daily_cap; the holder exemption covers `exemptQuota`
// calls per tab per slot-day while Tab.exempt_until_slot is ahead.
import fs from 'node:fs';
import path from 'node:path';
import { fromB64u, b58encode, b58decode } from './b58.mjs';
import { tabMessage, verify, sha256, meterStep, ZERO32 } from './receipt.mjs';

export const SLOTS_PER_DAY = 216_000n;

export class MeterError extends Error {
  constructor(status, code, msg) { super(msg); this.status = status; this.code = code; }
}

export function parseTabToken(token, programId) {
  let b;
  try { b = fromB64u(String(token).trim()); } catch { throw new MeterError(401, 'tab_token', 'tab token is not base64url'); }
  if (b.length !== 136) throw new MeterError(401, 'tab_token', 'tab token must be 136 bytes');
  const tab = b.subarray(0, 32), sessionPub = b.subarray(32, 64), expires = b.readBigUInt64LE(64), sig = b.subarray(72, 136);
  if (!verify(sessionPub, tabMessage(programId, tab, sessionPub, expires), sig)) throw new MeterError(401, 'tab_token', 'tab token signature is invalid');
  return { tab: Buffer.from(tab), sessionPub: Buffer.from(sessionPub), expiresSlot: expires };
}

/** Lab tab source: a JSON file { "<tab b58>": { session_key_hash hex, deposit, settled, daily_cap, exempt_until_slot, closing } }. */
export class FileTabSource {
  constructor(file) { this.file = file; }
  async get(tabB58) {
    let all = {};
    try { all = JSON.parse(fs.readFileSync(this.file, 'utf8')); } catch { return null; }
    const t = all[tabB58];
    if (!t) return null;
    return {
      sessionKeyHash: Buffer.from(t.session_key_hash, 'hex'), deposit: BigInt(t.deposit), settled: BigInt(t.settled || 0),
      dailyCap: BigInt(t.daily_cap), exemptUntilSlot: BigInt(t.exempt_until_slot || 0), closing: !!t.closing,
    };
  }
}

export class Meter {
  constructor({ dir, tabs, programId, feeLamports = 50_000n, exemptQuota = 2000 } = {}) {
    if (!programId) throw Error('meter: program id needed (tab tokens sign it)');
    this.programId = Buffer.from(programId);
    this.dir = dir;
    this.tabs = tabs;
    this.fee = BigInt(feeLamports);
    this.exemptQuota = exemptQuota;
    this.state = new Map(); // tab b58 -> { cumulative, chain, day, paidToday, exemptToday, calls, reserved }
    fs.mkdirSync(dir, { recursive: true });
  }

  load(tabB58) {
    if (this.state.has(tabB58)) return this.state.get(tabB58);
    let s = { cumulative: 0n, chain: ZERO32, day: -1n, paidToday: 0n, exemptToday: 0, calls: 0, reserved: 0n };
    try {
      const j = JSON.parse(fs.readFileSync(path.join(this.dir, tabB58 + '.json'), 'utf8'));
      s = { cumulative: BigInt(j.cumulative), chain: Buffer.from(j.meter_root, 'hex'), day: BigInt(j.day), paidToday: BigInt(j.paid_today), exemptToday: j.exempt_today, calls: j.calls, reserved: 0n };
    } catch { /* new tab */ }
    this.state.set(tabB58, s);
    return s;
  }
  save(tabB58, s) {
    const f = path.join(this.dir, tabB58 + '.json');
    const j = { tab: tabB58, cumulative: String(s.cumulative), meter_root: Buffer.from(s.chain).toString('hex'), day: String(s.day), paid_today: String(s.paidToday), exempt_today: s.exemptToday, calls: s.calls };
    fs.writeFileSync(f + '.tmp', JSON.stringify(j) + '\n');
    fs.renameSync(f + '.tmp', f);
  }

  /** Before the upstream call: check the token and the tab; reserve the fee. Returns a ticket for charge()/release(). */
  async authorize(token, slot) {
    const t = parseTabToken(token, this.programId);
    slot = BigInt(slot);
    if (t.expiresSlot < slot) throw new MeterError(401, 'tab_token_expired', 'tab token expired');
    const tabB58 = b58encode(t.tab);
    const tab = await this.tabs.get(tabB58);
    if (!tab) throw new MeterError(402, 'tab_unknown', 'no such tab');
    if (!sha256(t.sessionPub).equals(tab.sessionKeyHash)) throw new MeterError(401, 'tab_session', 'session key is not the tab session key');
    if (tab.closing) throw new MeterError(402, 'tab_closing', 'tab is closing');
    const s = this.load(tabB58);
    const day = slot / SLOTS_PER_DAY;
    if (s.day !== day) { s.day = day; s.paidToday = 0n; s.exemptToday = 0; }
    const exempt = tab.exemptUntilSlot >= slot && s.exemptToday < this.exemptQuota;
    if (!exempt) {
      const available = tab.deposit - s.cumulative - s.reserved;
      if (available < this.fee) throw new MeterError(402, 'tab_empty', 'tab deposit cannot cover the fee');
      if (s.paidToday + s.reserved + this.fee > tab.dailyCap) throw new MeterError(402, 'tab_daily_cap', 'tab daily cap reached');
      s.reserved += this.fee;
    } else s.exemptToday++; // counted on reservation so parallel calls cannot pass the quota
    return { tab: t.tab, tabB58, exempt, fee: exempt ? 0n : this.fee, settled: false };
  }
  release(ticket) {
    if (!ticket || ticket.settled) return;
    ticket.settled = true;
    const s = this.load(ticket.tabB58);
    if (ticket.exempt) s.exemptToday = Math.max(0, s.exemptToday - 1); else s.reserved -= ticket.fee;
  }
  /** After the leaf is sealed: book the fee into the cumulative and the meter chain. */
  charge(ticket, leaf) {
    if (!ticket || ticket.settled) return null;
    ticket.settled = true;
    const s = this.load(ticket.tabB58);
    s.calls++;
    if (!ticket.exempt) {
      s.reserved -= ticket.fee;
      s.cumulative += ticket.fee;
      s.paidToday += ticket.fee;
      s.chain = meterStep(s.chain, leaf, ticket.fee, s.cumulative);
    }
    this.save(ticket.tabB58, s);
    return { cumulative: s.cumulative, meterRoot: s.chain };
  }
  view(tabB58) {
    const s = this.load(tabB58);
    return { tab: tabB58, cumulative: String(s.cumulative), meter_root: Buffer.from(s.chain).toString('hex'), calls: s.calls, paid_today: String(s.paidToday), exempt_today: s.exemptToday };
  }
}

export const tabFromB58 = s => { const b = b58decode(s); if (b.length !== 32) throw Error('tab: 32 bytes'); return b; };
