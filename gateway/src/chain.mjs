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
/** Notary: key, index (u16), grade, status, ... (only the head of the layout is needed) */
export function decodeNotaryHead(data) {
  const b = Buffer.from(data);
  if (!b.subarray(0, 8).equals(disc('Notary'))) throw Error('not a Notary account');
  return { key: b.subarray(8, 40), index: b.readUInt16LE(40), grade: b[42], status: b[43] };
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
  constructor({ rpc, programId, ttlMs = 3_000, fetchImpl }) {
    this.rpc = rpc; this.program = typeof programId === 'string' ? b58decode(programId) : Buffer.from(programId); this.ttl = ttlMs; this.fetch = fetchImpl;
    this.freshFloorMs = 400;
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
  /** This notary's index (its meter slot on a Tab is index + 1), from the Notary account ["notary", key]; null until it is ACTIVE
   *  (a proposed, retired or faulted notary reserves nothing, so it admits no tab call). */
  async notaryIndex(notaryPub) {
    if (this.idx !== undefined && this.idx !== null) return this.idx;
    if (this.idxAt && Date.now() - this.idxAt < 30_000) return null;
    this.idxAt = Date.now();
    const [addr] = findProgramAddress([Buffer.from('notary'), Buffer.from(notaryPub)], this.program);
    const a = await getAccount(this.rpc, addr, this.fetch);
    const head = a && a.owner === b58encode(this.program) ? decodeNotaryHead(a.data) : null;
    this.idx = head && head.status === 1 ? head.index : null;
    return this.idx;
  }
}
