/* A stand-in notary for tests and drills: it writes the store exactly as the gateway does (CONTRACT §6) from receipts it
   makes up, and it can misbehave on purpose (swap a promised leaf, sign two heads) for the fault drills. The real
   notary is `gateway/`; nothing here ships in the witness's decisions. */
import { randomBytes } from 'node:crypto';
import { concat, u16le, u64le, b58 } from './bytes.mjs';
import { encodeReceipt, decodeReceipt, leafOf, promiseMsg, headMsg, FLAG } from './receipt.mjs';
import { root as merkleRoot } from './merkle.mjs';
import { batchPath, attPath } from './store.mjs';
import { headJson } from './batch.mjs';

const MODELS = [[1, 1, 'claude-haiku-4-5', 'claude-haiku-4-5-20251001'], [2, 2, 'gpt-5-mini', 'gpt-5-mini-2025-08-07'], [3, 4, 'gemini-2.5-flash', 'gemini-2.5-flash'], [4, 2, 'grok-4-fast', 'grok-4-fast'], [5, 2, 'openai/gpt-5-mini', 'openai/gpt-5-mini']];

export function fakeReceipt({ notary, seq, index, afterSlot, grade = 0, tab = new Uint8Array(32), k = 0 }) {
  const [provider_id, endpoint_id, req, rep] = MODELS[k % MODELS.length];
  return {
    version: 1, notary, batch_seq: BigInt(seq), leaf_index: index, provider_id, endpoint_id, model_requested: req, model_reported: rep,
    request_commit: randomBytes(32), response_commit: randomBytes(32), usage_in: 100 + k, usage_out: 40 + k,
    provider_request_id_hash: randomBytes(32), tls_spki_hash: randomBytes(32), after_blockhash: randomBytes(32), after_slot: BigInt(afterSlot),
    t_start_ms: 1n, t_end_ms: 2n, tab, flags: FLAG.SALTED | (grade << FLAG.GRADE_SHIFT),
  };
}

export class SimNotary {
  constructor({ store, programId, domain, key, grade = 0 }) { Object.assign(this, { store, programId, domain, key, grade }); this.notary = key.publicKey; this.nb = b58(key.publicKey); }

  /** writes a whole batch; `mutate(i, receipt)` may alter receipts after their promise is signed (fault drills) */
  async writeBatch(seq, n, { afterSlot = 100n, mutate = null, tab, issueLag = 1n, writeHead = true } = {}) {
    const promised = [], receipts = [], promises = [], leaves = [], ids = [], issue = [];
    const P = this.programId, D = this.domain, N = this.notary;
    for (let i = 0; i < n; i++) {
      const r = fakeReceipt({ notary: this.notary, seq, index: i, afterSlot: BigInt(afterSlot) + BigInt(i % 7), grade: this.grade, tab, k: i });
      const bytes = encodeReceipt(r);
      const leaf = leafOf(bytes);
      const issueSlot = BigInt(r.after_slot) + BigInt(issueLag);
      const sig = this.key.sign(promiseMsg(P, D, N, seq, i, leaf, issueSlot));
      promised.push({ index: i, receipt: r, bytes, leaf, sig, issueSlot, msg: promiseMsg(P, D, N, seq, i, leaf, issueSlot) });
      let finalBytes = bytes, finalLeaf = leaf, finalSig = sig;
      if (mutate) {
        const m = mutate(i, { ...r });
        if (m) { finalBytes = encodeReceipt(m); finalLeaf = leafOf(finalBytes); finalSig = this.key.sign(promiseMsg(P, D, N, seq, i, finalLeaf, issueSlot)); }
      }
      receipts.push(concat(u16le(finalBytes.length), finalBytes)); promises.push(finalSig); leaves.push(finalLeaf); ids.push(randomBytes(16)); issue.push(u64le(issueSlot));
    }
    const all = leaves.map((_, i) => decodeAfter(receipts[i]));
    const head = { notary: this.notary, seq: BigInt(seq), size: n, root: merkleRoot(leaves), first_after_slot: min(all), last_after_slot: max(all) };
    head.head_sig = this.key.sign(headMsg(this.programId, this.domain, this.notary, head));
    const p = f => batchPath(this.nb, seq, f);
    await this.store.put(p('receipts.bin'), concat(...receipts));
    await this.store.put(p('promises.bin'), concat(...promises));
    await this.store.put(p('leaves.bin'), concat(...leaves));
    await this.store.put(p('ids.bin'), concat(...ids));
    await this.store.put(p('issue.bin'), concat(...issue));
    if (writeHead) await this.store.put(p('head.json'), Buffer.from(JSON.stringify(headJson(head))));
    return { head, promised, leaves, ids };
  }

  /** a second signed head for the same seq (equivocation drill); not written to the store */
  signHead(h) { const head = { ...h }; head.head_sig = this.key.sign(headMsg(this.programId, this.domain, this.notary, head)); return head; }

  async writeAttestation({ platform, quote, collateral, eventLog }) {
    await this.store.put(attPath(this.nb, 'platform'), Buffer.from(platform));
    if (quote) await this.store.put(attPath(this.nb, 'quote.bin'), quote);
    if (collateral) await this.store.put(attPath(this.nb, 'collateral.json'), Buffer.from(JSON.stringify(collateral)));
    if (eventLog) await this.store.put(attPath(this.nb, 'event_log.json'), Buffer.from(JSON.stringify(eventLog)));
  }
}

const decodeAfter = rec => decodeReceipt(rec.slice(2)).after_slot;
const min = a => a.reduce((x, y) => (y < x ? y : x));
const max = a => a.reduce((x, y) => (y > x ? y : x));
