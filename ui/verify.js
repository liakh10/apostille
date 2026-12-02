// In-browser verification of one receipt (also runs in Node 20: WebCrypto only, no dependencies).
// Bytes follow CONTRACT §0 + §3 (draft): leaf = sha256(0x00 ‖ "APOSTILLE-1" ‖ borsh(Receipt)), promise = ed25519 over
// "APOSTILLE-PROMISE-1" ‖ batch_seq u64 ‖ leaf_index u32 ‖ leaf, RFC 6962/9162 Merkle (node prefix 0x01).
// When @apostille/sdk ships a browser build, receipt.js prefers it (window.ApostilleSDK) and this file stays the fallback;
// site/test checks this encoder against program/test/vectors.json once the program part publishes it.
import { fromHex, toHex, unb58 } from './fmt.js';

const enc = new TextEncoder();
const subtle = globalThis.crypto.subtle;

export async function sha256(...parts) {
  const len = parts.reduce((a, p) => a + p.length, 0);
  const buf = new Uint8Array(len);
  let o = 0;
  for (const p of parts) { buf.set(p, o); o += p.length; }
  return new Uint8Array(await subtle.digest('SHA-256', buf));
}

const bytes32 = (x, name) => {
  if (x instanceof Uint8Array) return x;
  const s = String(x || '');
  const b = /^[0-9a-f]{64}$/i.test(s) ? fromHex(s) : s ? unb58(s) : new Uint8Array(32);
  if (b.length !== 32) throw new Error(`${name}: expected 32 bytes`);
  return b;
};
const u = (n, size) => {
  const out = new Uint8Array(size);
  let v = BigInt(String(n ?? 0));
  for (let i = 0; i < size; i++) { out[i] = Number(v & 0xffn); v >>= 8n; }
  return out;
};
const str = (s, max = 64) => {
  const b = enc.encode(String(s ?? ''));
  if (b.length > max) throw new Error('string over 64 bytes');
  return Uint8Array.from([b.length, ...b]);
};

/** borsh(Receipt) in the CONTRACT §3 draft order */
export function encodeReceipt(r) {
  return concat(
    u(r.version ?? 1, 1),
    bytes32(r.notary, 'notary'),
    u(r.batch_seq, 8), u(r.leaf_index, 4),
    u(r.provider_id, 2), u(r.endpoint_id, 2),
    str(r.model_requested), str(r.model_reported),
    bytes32(r.request_commit, 'request_commit'), bytes32(r.response_commit, 'response_commit'),
    u(r.usage_in, 4), u(r.usage_out, 4),
    bytes32(r.provider_request_id_hash, 'provider_request_id_hash'), bytes32(r.tls_spki_hash, 'tls_spki_hash'),
    bytes32(r.after_blockhash, 'after_blockhash'), u(r.after_slot, 8),
    u(r.t_start_ms, 8), u(r.t_end_ms, 8),
    bytes32(r.tab, 'tab'),
    u(r.flags, 2),
  );
}

function concat(...parts) {
  const out = new Uint8Array(parts.reduce((a, p) => a + p.length, 0));
  let o = 0;
  for (const p of parts) { out.set(p, o); o += p.length; }
  return out;
}

export async function leafHash(r) {
  return sha256(Uint8Array.of(0), enc.encode('APOSTILLE-1'), encodeReceipt(r));
}

export const promiseMessage = (seq, index, leaf) => concat(enc.encode('APOSTILLE-PROMISE-1'), u(seq, 8), u(index, 4), leaf);

export async function node(l, r) { return sha256(Uint8Array.of(1), l, r); }

/** RFC 9162 §2.1.3.2 inclusion proof verification */
export async function verifyInclusion(leaf, index, size, path, root) {
  index = BigInt(index); size = BigInt(size);
  if (index >= size) return false;
  let fn = index, sn = size - 1n, r = leaf;
  for (const p0 of path) {
    const p = typeof p0 === 'string' ? fromHex(p0) : p0;
    if (sn === 0n) return false;
    if ((fn & 1n) === 1n || fn === sn) {
      r = await node(p, r);
      if ((fn & 1n) === 0n) while ((fn & 1n) === 0n && fn !== 0n) { fn >>= 1n; sn >>= 1n; }
    } else {
      r = await node(r, p);
    }
    fn >>= 1n; sn >>= 1n;
  }
  return sn === 0n && toHex(r) === toHex(typeof root === 'string' ? fromHex(root) : root);
}

/** RFC 6962 tree head and audit paths (fixtures and the lab only) */
export async function mth(leaves) {
  if (leaves.length === 0) return sha256();
  if (leaves.length === 1) return leaves[0];
  const k = split(leaves.length);
  return node(await mth(leaves.slice(0, k)), await mth(leaves.slice(k)));
}
export async function auditPath(m, leaves) {
  if (leaves.length <= 1) return [];
  const k = split(leaves.length);
  if (m < k) return [...await auditPath(m, leaves.slice(0, k)), await mth(leaves.slice(k))];
  return [...await auditPath(m - k, leaves.slice(k)), await mth(leaves.slice(0, k))];
}
const split = n => { let k = 1; while (k * 2 < n) k *= 2; return k; };

export async function ed25519Verify(pub, msg, sig) {
  try {
    const key = await subtle.importKey('raw', bytes32(pub, 'notary'), { name: 'Ed25519' }, false, ['verify']);
    return await subtle.verify({ name: 'Ed25519' }, key, typeof sig === 'string' ? fromHex(sig) : sig, msg);
  } catch (e) {
    if (/Ed25519|not supported|Unrecognized/i.test(String(e?.message || e))) return null;   // browser without Ed25519
    return false;
  }
}

/**
 * Run every check the receipt page shows. Returns [{ id, label, ok: true|false|null, detail }] in order.
 * view: the raw /v1/receipts/:id object (receipt fields + leaf + promise_sig + batch + proof)
 */
export async function checkReceipt(v) {
  const r = v.receipt || {};
  const out = [];
  let leaf = null;
  try {
    leaf = await leafHash(r);
    const match = !v.leaf || toHex(leaf) === String(v.leaf).toLowerCase();
    out.push({ id: 'leaf', label: 'Leaf recomputed from the receipt', ok: match, detail: toHex(leaf) });
  } catch (e) {
    out.push({ id: 'leaf', label: 'Leaf recomputed from the receipt', ok: false, detail: String(e.message || e) });
  }
  if (leaf && v.promise_sig) {
    const ok = await ed25519Verify(r.notary, promiseMessage(r.batch_seq, r.leaf_index, leaf), v.promise_sig);
    out.push({ id: 'promise', label: 'Promise signed by the notary key', ok, detail: ok === null ? 'this browser cannot check Ed25519; use npx apostille verify' : `batch ${r.batch_seq}, leaf ${r.leaf_index}` });
  } else {
    out.push({ id: 'promise', label: 'Promise signed by the notary key', ok: false, detail: 'no promise signature in the record' });
  }
  if (!v.batch || !v.proof) {
    out.push({ id: 'inclusion', label: 'Leaf included in the batch root', ok: null, detail: 'the batch has not landed yet' });
    out.push({ id: 'anchor', label: 'Batch root anchored on Solana', ok: null, detail: 'waiting for the next batch' });
    out.push({ id: 'witness', label: 'Batch co-signed by witnesses', ok: null, detail: 'after the batch lands' });
  } else {
    const ok = leaf ? await verifyInclusion(leaf, v.proof.index ?? r.leaf_index, v.proof.size ?? v.batch.size, v.proof.path || [], v.batch.root) : false;
    out.push({ id: 'inclusion', label: 'Leaf included in the batch root', ok, detail: `${(v.proof.path || []).length} hashes to root ${String(v.batch.root).slice(0, 16)}…` });
    out.push({ id: 'anchor', label: 'Batch root anchored on Solana', ok: v.batch.slot ? true : null, detail: v.batch.slot ? `post_batch at slot ${v.batch.slot}` : 'not yet on chain' });
    const n = Array.isArray(v.batch.cosigns) ? v.batch.cosigns.length : Number(v.batch.cosigns) || 0;
    const q = Number(v.batch.quorum) || 3;
    out.push({ id: 'witness', label: 'Batch co-signed by witnesses', ok: n >= q ? true : null, detail: `${n} of ${q} needed` });
  }
  const grade = v.grade || 'B';
  out.push({ id: 'grade', label: grade === 'B' ? 'Grade B: signed by our server key, not sealed hardware' : `Grade ${grade}: key sealed in measured hardware`, ok: grade === 'B' ? null : true, detail: v.measurement?.digest ? `measurement ${String(v.measurement.digest).slice(0, 16)}…` : '' });
  if (v.fault) out.push({ id: 'fault', label: 'Notary faulted: receipts after the fault slot do not verify', ok: false, detail: `slot ${v.fault.slot}` });
  return out;
}
