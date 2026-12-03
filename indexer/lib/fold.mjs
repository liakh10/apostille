/* The indexer's reducer: program events (in slot order) → the state /v1 reads (api/v1/_source.js INDEXER_SHAPE), plus the
   cosigner set per batch (AP-15) and the fault list. Pure: (state, event, ctx) → state, so a replay from the first
   signature always gives the same state. Account snapshots (Config counters, pools, notaries, witnesses, tabs) are merged
   by the poller after the events; they never invent entries the events did not name. */

import { signersNext } from '../../log/lib/receipt.mjs';
import { fromB58, fromHex, hex, b58 } from '../../log/lib/bytes.mjs';

const str = v => (typeof v === 'bigint' ? v.toString() : v);
const num = v => (typeof v === 'bigint' ? Number(v) : v);
const hexOf = v => (v instanceof Uint8Array ? Buffer.from(v).toString('hex') : v);

export function emptyState(programId) {
  return {
    v: 1, slot: 0, program_id: programId, cursor: null, events_seen: 0,
    config: { calls_paid: 0, calls_exempt: 0, tokens_in: 0, tokens_out: 0, batches: 0, epochs: 0, faults: 0, witness_quorum: null, fee_lamports: null, cosigns: 0, leaves: 0 },
    pools: { ops: 0, witness_pool: 0, fidelity: 0, treasury: 0 },
    batches: {}, epochs: {}, notaries: [], witnesses: [], tabs: {}, programs: {}, feeds: [], faults: [], measurements: {},
  };
}

const notaryOf = (s, key) => {
  let n = s.notaries.find(x => x.pubkey === key);
  if (!n) { n = { pubkey: key, grade: null, status: 'proposed', measurement: null, activate_after_slot: null, next_seq: 0, vouches: [] }; s.notaries.push(n); }
  return n;
};
const witnessOf = (s, key) => {
  let w = s.witnesses.find(x => x.pubkey === key);
  if (!w) { w = { pubkey: key, owner: null, index: null, earned: 0, claimed: 0, last_cosigned_seq: null, cosigns: 0, registered_slot: null }; s.witnesses.push(w); }
  return w;
};
const STATUS = ['proposed', 'active', 'retired', 'faulted'];

/** ctx = {sig, slot, caller} */
export function apply(s, ev, ctx) {
  const d = ev.data;
  s.events_seen++;
  switch (ev.name) {
    case 'ConfigInit': s.admin = d.admin; s.dev = d.dev; break;
    case 'ParamsSet': s.config.witness_quorum = num(d.params.witness_quorum); s.config.fee_lamports = num(d.params.fee_per_call); s.params = jsonify(d.params); break;
    case 'MeasurementEvent': {
      const k = hexOf(d.digest);
      const m = s.measurements[k] || (s.measurements[k] = { digest: k, platform: d.platform, status: null, active_after_slot: null });
      m.status = ['proposed', 'active', 'retired', 'closed'][d.action] ?? d.action; m.active_after_slot = num(d.active_after_slot); m.platform = d.platform;
      break;
    }
    case 'NotaryEvent': {
      const n = notaryOf(s, d.notary);
      if (d.action === 0) { n.grade = d.grade; n.measurement = hexOf(d.measurement); n.index = d.index; n.proposed_slot = ctx.slot; }
      if (d.action === 1 && d.witness && !n.vouches.includes(d.witness)) n.vouches.push(d.witness);
      if (d.action === 2) { n.status = 'active'; n.activated_slot = ctx.slot; }
      if (d.action === 3) n.status = 'retired';
      if (d.action === 4) n.status = 'closed';
      break;
    }
    case 'BatchPosted': {
      const key = `${d.notary}/${str(d.seq)}`;
      s.batches[key] = { notary: d.notary, seq: str(d.seq), slot: num(d.slot), tx: ctx.sig, root: hexOf(d.root), size: d.size, first_after_slot: str(d.first_after_slot), last_after_slot: str(d.last_after_slot), cosigns: [], signers_hash: '00'.repeat(32) };
      const n = notaryOf(s, d.notary);
      n.next_seq = Math.max(n.next_seq ?? 0, num(d.seq) + 1);
      n.last_batch_slot = num(d.slot);
      break;
    }
    case 'Cosigned': {
      const key = `${d.notary}/${str(d.seq)}`;
      const b = s.batches[key];
      if (b && !b.cosigns.some(c => c.witness === d.witness)) {
        b.cosigns.push({ witness: d.witness, slot: ctx.slot, tx: ctx.sig, credit: str(d.credit) });
        b.signers_hash = hex(signersNext(fromHex(b.signers_hash, 32), fromB58(d.witness, 32)));
      }
      const w = witnessOf(s, d.witness);
      w.cosigns++; w.last_cosigned_seq = str(d.seq); w.last_cosign_slot = ctx.slot;
      break;
    }
    case 'EpochFolded': {
      s.epochs[`${d.notary}/${str(d.n)}`] = { notary: d.notary, n: str(d.n), root: hexOf(d.root), first_seq: str(d.first_seq), last_seq: (BigInt(d.first_seq) + BigInt(d.count) - 1n).toString(), count: d.count, slot: ctx.slot, tx: ctx.sig };
      break;
    }
    case 'FaultProven': {
      s.faults.push({ notary: d.notary, kind: ['', 'omission', 'late', 'equivocation'][d.kind] ?? d.kind, seq: str(d.seq), prover: d.prover, recipient: d.recipient, bounty: str(d.bounty), forfeited: str(d.forfeited ?? 0), slot: ctx.slot, tx: ctx.sig });
      const n = notaryOf(s, d.notary);
      n.status = 'faulted'; n.faulted_slot = ctx.slot; n.fault_seq = str(d.seq);
      break;
    }
    case 'Verified': {
      if (ctx.caller) {
        const p = s.programs[ctx.caller] || (s.programs[ctx.caller] = { calls: 0, first_slot: ctx.slot, last_slot: ctx.slot });
        p.calls++; p.last_slot = ctx.slot;
      }
      s.verifies = (s.verifies || 0) + 1;
      break;
    }
    case 'WitnessEvent': {
      const w = witnessOf(s, d.witness);
      if (d.action === 0) { w.owner = d.owner; w.index = d.index; w.registered_slot = ctx.slot; }
      if (d.action === 1) w.claimed = (BigInt(w.claimed || 0) + BigInt(d.lamports)).toString();
      if (d.action === 2) w.closed = true;
      break;
    }
    case 'TabEvent': {
      const t = s.tabs[d.tab] || (s.tabs[d.tab] = { owner: d.owner, id: str(d.id), deposit: '0', settled: '0', closed: false, opened_slot: ctx.slot });
      if (d.action === 4) t.close_requested_slot = num(d.slot);
      if (d.action === 5) t.closed = true;
      t.last_slot = ctx.slot;
      break;
    }
    case 'Reserved': {
      const t = s.tabs[d.tab] || (s.tabs[d.tab] = { owner: null, id: null, deposit: '0', settled: '0', closed: false });
      (t.reserved ||= {})[d.notary] = str(d.reserved);
      break;
    }
    case 'Settled': {
      const t = s.tabs[d.tab] || (s.tabs[d.tab] = { owner: null, id: null, deposit: '0', settled: '0', closed: false });
      t.settled = (BigInt(t.settled || 0) + BigInt(d.amount)).toString();
      t.calls = (BigInt(t.calls || 0) + BigInt(d.calls)).toString();
      if (d.exempt_dropped !== undefined && BigInt(d.exempt_dropped) > 0n) t.exempt_dropped = (BigInt(t.exempt_dropped || 0) + BigInt(d.exempt_dropped)).toString();
      break;
    }
    default: break;
  }
  return s;
}

/** merges account snapshots read by address (never by scan) */
export function mergeAccounts(s, { config, pools, notaries = {}, witnesses = {}, tabs = {}, slot }) {
  if (slot) s.slot = slot;
  if (config) {
    // base58 genesis hash (Config.domain), what api/v1 reads (INDEXER_SHAPE) to check tab tokens and answer /v1
    if (config.domain) s.domain = b58(Uint8Array.from(config.domain));
    const c = config.counters || {};
    Object.assign(s.config, {
      calls_paid: num(c.calls_paid ?? 0), calls_exempt: num(c.calls_exempt ?? 0), tokens_in: num(c.tokens_in ?? 0), tokens_out: num(c.tokens_out ?? 0),
      batches: num(c.batches ?? 0), epochs: num(c.epochs ?? 0), faults: num(c.faults ?? 0), cosigns: num(c.cosigns ?? 0), leaves: num(c.leaves ?? 0),
      fees_settled: num(c.fees_settled ?? 0), bounties_paid: num(c.bounties_paid ?? 0), tabs_open: num(c.tabs_open ?? 0),
      witness_quorum: num(config.params?.witness_quorum ?? s.config.witness_quorum), fee_lamports: num(config.params?.fee_per_call ?? s.config.fee_lamports),
    });
    s.params = jsonify(config.params);
  }
  if (pools) Object.assign(s.pools, pools);
  for (const [key, n] of Object.entries(notaries)) {
    if (!n) continue;
    const x = notaryOf(s, key);
    Object.assign(x, { index: n.index ?? x.index, grade: n.grade, status: STATUS[n.status] ?? n.status, measurement: hexOf(n.measurement), activate_after_slot: num(n.activate_after_slot), next_seq: num(n.next_seq),
      epochs_folded: num(n.epochs_folded), epoch_batches: n.epoch_batches, batch_log: n.batch_log, quote_hash: hexOf(n.quote_hash), leaves: num(n.leaves), bond: str(n.bond ?? 0) });
    if (n.status === 3) { x.fault_seq = str(n.fault_seq); x.faulted_slot = num(n.fault_slot ?? x.faulted_slot); }
  }
  for (const [key, w] of Object.entries(witnesses)) {
    if (!w) continue;
    Object.assign(witnessOf(s, key), { owner: w.owner, index: w.index, earned: str(w.earned), claimed: str(w.claimed), cosigns: num(w.cosigns), vouches: w.vouches, bond: str(w.bond ?? 0) });
  }
  for (const [key, t] of Object.entries(tabs)) {
    if (!t || !s.tabs[key]) continue;
    Object.assign(s.tabs[key], { owner: t.owner, id: str(t.id), mint: t.mint, deposit: str(t.deposit), settled: str(t.settled), daily_cap: str(t.daily_cap ?? 0), exempt_until_slot: num(t.exempt_until_slot ?? 0), close_requested_slot: num(t.close_requested_slot ?? t.close_at ?? 0) });
  }
  return s;
}

export function jsonify(v) {
  if (v === null || v === undefined) return v;
  if (typeof v === 'bigint') return v.toString();
  if (v instanceof Uint8Array) return Buffer.from(v).toString('hex');
  if (Array.isArray(v)) return v.map(jsonify);
  if (typeof v === 'object') return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, jsonify(x)]));
  return v;
}
