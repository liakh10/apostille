// Read-only chain access for the meter (CONTRACT §1, §8): the Tab and Holder accounts by address with getAccountInfo (no account
// scans, Agave 5.0 safe), decoded by hand from the IDL layout (Anchor: 8-byte discriminator, then Borsh), and PDA derivation.
import crypto from 'node:crypto';
import { b58encode, b58decode } from './b58.mjs';

// ed25519 point check (PDAs must be off the curve): decompress y, x^2 = (y^2 - 1) / (d y^2 + 1) must have a square root.
const P = 2n ** 255n - 19n;
const D = mod(-121665n * inv(121666n));
function mod(a) { const r = a % P; return r < 0n ? r + P : r; }
function pow(b, e) { let r = 1n; b = mod(b); while (e > 0n) { if (e & 1n) r = mod(r * b); b = mod(b * b); e >>= 1n; } return r; }
function inv(a) { return pow(a, P - 2n); }
export function isOnCurve(bytes) {
  const b = Buffer.from(bytes);
  let y = 0n;
  for (let i = 31; i >= 0; i--) y = (y << 8n) | BigInt(i === 31 ? b[i] & 0x7f : b[i]);
  if (y >= P) return false;
  const u = mod(y * y - 1n), v = mod(D * y * y + 1n);
  const x2 = mod(u * inv(v));
  if (x2 === 0n) return true;
  return pow(x2, (P - 1n) / 2n) === 1n; // Euler's criterion
}

export function findProgramAddress(seeds, programId) {
  const prog = Buffer.from(programId);
  for (let bump = 255; bump >= 0; bump--) {
    const h = crypto.createHash('sha256');
    for (const s of seeds) h.update(Buffer.from(s));
    h.update(Buffer.from([bump])).update(prog).update('ProgramDerivedAddress');
    const addr = h.digest();
    if (!isOnCurve(addr)) return [addr, bump];
  }
  throw Error('no PDA');
}

const disc = name => crypto.createHash('sha256').update(`account:${name}`).digest().subarray(0, 8);

class Rd {
  constructor(b) { this.b = b; this.o = 8; }
  key() { const v = this.b.subarray(this.o, this.o + 32); this.o += 32; return Buffer.from(v); }
  u8() { return this.b[this.o++]; }
  u32() { const v = this.b.readUInt32LE(this.o); this.o += 4; return v; }
  u64() { const v = this.b.readBigUInt64LE(this.o); this.o += 8; return v; }
  bytes(n) { const v = this.b.subarray(this.o, this.o + n); this.o += n; return Buffer.from(v); }
}

/** Tab: owner, id, mint, deposit, settled, fee, session_key_hash, daily_cap, day, spent_today, min_grade, close_at, opened_slot, meters[4], bump.
 *  Meter (52 B): notary u32 (index + 1, 0 = empty), paid, exempt, tokens_in, tokens_out, reserved, charged (u64 each; A2-04/A2-16). */
export function decodeTab(data) {
  const b = Buffer.from(data);
  if (!b.subarray(0, 8).equals(disc('Tab'))) throw Error('not a Tab account');
  const r = new Rd(b);
  const t = {
    owner: r.key(), id: r.u64(), mint: r.key(), deposit: r.u64(), settled: r.u64(), fee: r.u64(), sessionKeyHash: r.bytes(32), dailyCap: r.u64(),
    day: r.u64(), spentToday: r.u64(), minGrade: r.u8(), closeAt: r.u64(), openedSlot: r.u64(), meters: [],
  };
  for (let i = 0; i < 4; i++) t.meters.push({ notary: r.u32(), paid: r.u64(), exempt: r.u64(), tokensIn: r.u64(), tokensOut: r.u64(), reserved: r.u64(), charged: r.u64() });
  t.bump = r.u8();
  if (r.o !== b.length) throw Error('Tab account: unexpected size (layout changed?)');
  return t;
}
/** Holder: owner, tab, until_slot, day, used_today, payer, bump */
export function decodeHolder(data) {
  const b = Buffer.from(data);
  if (!b.subarray(0, 8).equals(disc('Holder'))) throw Error('not a Holder account');
  const r = new Rd(b);
  return { owner: r.key(), tab: r.key(), untilSlot: r.u64(), day: r.u64(), usedToday: r.u32(), payer: r.key(), bump: r.u8() };
}
/** Notary (468 B; offsets from the IDL): key @8, index u16 @40, grade @42, status @43 (0 proposed, 1 active, 2 retired, 3 faulted),
 *  next_seq u64 @228 (the next batch the chain expects), max_merge_slots u64 @248. */
export function decodeNotaryHead(data) {
  const b = Buffer.from(data);
  if (!b.subarray(0, 8).equals(disc('Notary'))) throw Error('not a Notary account');
  if (b.length < 256) throw Error('Notary account: unexpected size (layout changed?)');
  return { key: b.subarray(8, 40), index: b.readUInt16LE(40), grade: b[42], status: b[43], nextSeq: b.readBigUInt64LE(228), maxMergeSlots: b.readBigUInt64LE(248) };
}
export const NOTARY_STATUS = ['proposed', 'active', 'retired', 'faulted'];
/** Config (515 B; offsets from the IDL): params.fee_per_call u64 @137, params.exempt_quota u32 @153, params.day_slots u64 @173. */
export function decodeConfigParams(data) {
  const b = Buffer.from(data);
  if (!b.subarray(0, 8).equals(disc('Config'))) throw Error('not a Config account');
  if (b.length < 181) throw Error('Config account: unexpected size (layout changed?)');
  return { feePerCall: b.readBigUInt64LE(137), exemptQuota: b.readUInt32LE(153), daySlots: b.readBigUInt64LE(173) };
}

export async function rpcCall(url, method, params, fetchImpl = globalThis.fetch) {
  const r = await fetchImpl(url, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }), signal: AbortSignal.timeout(8_000) });
  const j = await r.json();
  if (j.error) throw Error(`rpc ${method}: ${j.error.message}`);
  return j.result;
}
export async function getAccount(url, address, fetchImpl) {
  const res = await rpcCall(url, 'getAccountInfo', [typeof address === 'string' ? address : b58encode(address), { encoding: 'base64', commitment: 'confirmed' }], fetchImpl);
  if (!res?.value) return null;
  return { data: Buffer.from(res.value.data[0], 'base64'), owner: res.value.owner, lamports: res.value.lamports };
}

/**
 * Tab source on chain. `get(tabB58)` returns the Tab plus the owner's Holder (when it points at this tab), cached for `ttlMs` so a busy
 * tab costs one RPC read per few seconds, not one per call.
 */
export class ChainTabSource {
  constructor({ rpc, programId, ttlMs = 3_000, statusTtlMs = 3_000, statusMaxAgeMs = 30_000, fetchImpl }) {
    this.rpc = rpc; this.program = typeof programId === 'string' ? b58decode(programId) : Buffer.from(programId); this.ttl = ttlMs; this.fetch = fetchImpl;
    this.freshFloorMs = 400; this.statusTtlMs = statusTtlMs; this.statusMaxAgeMs = statusMaxAgeMs;
    this.cache = new Map();
  }
  /** `fresh`: skip the cache (the caller just saw a reservation run out), but never read more often than every `freshFloorMs`. */
  async get(tabB58, { fresh = false } = {}) {
    const c = this.cache.get(tabB58);
    if (c && Date.now() - c.at < (fresh ? this.freshFloorMs : this.ttl)) return c.v;
    const acc = await getAccount(this.rpc, tabB58, this.fetch);
    let v = null;
    if (acc && acc.owner === b58encode(this.program)) {
      const t = decodeTab(acc.data);
      const [holderAddr] = findProgramAddress([Buffer.from('holder'), t.owner], this.program);
      const h = await getAccount(this.rpc, holderAddr, this.fetch);
      let holder = null;
      if (h && h.owner === b58encode(this.program)) { const hd = decodeHolder(h.data); if (hd.tab.equals(b58decode(tabB58))) holder = hd; }
      v = { ...t, holder };
    }
    this.cache.set(tabB58, { at: Date.now(), v });
    if (this.cache.size > 10_000) this.cache.delete(this.cache.keys().next().value);
    return v;
  }
  /**
   * This notary's own account, re-read every `statusTtlMs` (audit A2-24: a fault or a retirement must stop the gateway within
   * seconds, so the status is never read once and kept). Returns { index, status, nextSeq, maxMergeSlots, at } or null when the
   * account does not exist; a failed read keeps the last answer for `statusMaxAgeMs`, then throws (callers fail closed).
   */
  async notaryState(notaryPub, { fresh = false } = {}) {
    const now = Date.now();
    if (this.nst && !fresh && now - this.nst.at < this.statusTtlMs) return this.nst.v;
    if (this.nstPending) return this.nstPending;
    this.nstPending = (async () => {
      try {
        const [addr] = findProgramAddress([Buffer.from('notary'), Buffer.from(notaryPub)], this.program);
        const a = await getAccount(this.rpc, addr, this.fetch);
        const v = a && a.owner === b58encode(this.program) ? { ...decodeNotaryHead(a.data), at: Date.now() } : null;
        this.nst = { at: Date.now(), v };
        return v;
      } catch (e) {
        if (this.nst && Date.now() - this.nst.at < this.statusMaxAgeMs) return this.nst.v;
        throw e;
      } finally { this.nstPending = null; }
    })();
    return this.nstPending;
  }
  /** The program's live params the meter depends on (fee_per_call, day_slots, exempt_quota), re-read every minute: set_params must
   *  not desync the reservation offers. A failed read keeps the last answer; none yet: throws. */
  async params() {
    if (this.par && Date.now() - this.par.at < 60_000) return this.par.v;
    try {
      const [addr] = findProgramAddress([Buffer.from('config')], this.program);
      const a = await getAccount(this.rpc, addr, this.fetch);
      if (!a || a.owner !== b58encode(this.program)) throw Error('no Config account');
      this.par = { at: Date.now(), v: decodeConfigParams(a.data) };
    } catch (e) { if (!this.par) throw e; }
    return this.par.v;
  }
  /** The index of this notary while it is ACTIVE on chain (its meter slot on a Tab is index + 1), else null. Never sticky. */
  async notaryIndex(notaryPub) {
    const st = await this.notaryState(notaryPub);
    return st && st.status === 1 ? st.index : null;
  }
}
