// The notary's side of the log (CONTRACT §3, §6). The gateway is the only holder of the notary key, so it assigns (seq, index) when a
// leaf is final, signs the promise (with the issue slot, audit AP-01/AP-02), appends the leaf to the open batch, and closes the batch
// (signed head) once `batchSlots` slots passed since its first issue slot, or at `maxLeaves`. The verifier's batcher posts closed
// batches (head.json present) on chain.
//
// Layout per batch: <dir>/<notary_b58>/<seq>/
//   leaves.bin    32 bytes per leaf, index order
//   receipts.bin  u16 length || borsh Receipt, per leaf
//   promises.bin  64-byte Ed25519 promise signature, per leaf
//   issue.bin     u64 issue_slot per leaf (signed inside the promise)
//   ids.bin       16-byte Apostille-Id handle per leaf (base58 of these bytes is the id)
//   published.jsonl  opt-in plaintext {"index","salt","request","response"} (the Register)
//   head.json     {v:1, notary, seq, size, root, first_after_slot, last_after_slot, head_sig}, written last, atomically: closed
// Per notary: <dir>/<notary_b58>/attestation/{platform, quote.bin, event_log.json} (CONTRACT §5).
// Every append is fsynced before the promise is returned to the caller.
import fs from 'node:fs';
import path from 'node:path';
import { encodeReceipt, decodeReceipt, leafOf, promiseMessage, headMessage } from './receipt.mjs';
import { root as merkleRoot, proof as merkleProof } from './merkle.mjs';
import { b58encode, b58decode } from './b58.mjs';

export class NotaryLog {
  constructor({ dir, notary, batchSlots = 150, maxLeaves = 4096, firstSeq = 0n, onClose } = {}) {
    this.base = path.join(dir, notary.pubB58);
    this.notary = notary;
    this.batchSlots = BigInt(batchSlots);
    this.maxLeaves = maxLeaves;
    this.onClose = onClose;
    this.open = null;
    this.ids = new Map(); // id -> { seq, index }
    this.closing = new Set();
    this.closedCache = new Map(); // seq -> loaded batch (small LRU)
    fs.mkdirSync(this.base, { recursive: true, mode: 0o755 });
    this.nextSeq = BigInt(firstSeq);
    this.writeAttestation();
    this.recover();
  }

  batchDir(seq) { return path.join(this.base, String(seq)); }

  recover() {
    const seqs = fs.readdirSync(this.base).filter(n => /^\d+$/.test(n)).map(BigInt).sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
    for (const seq of seqs) {
      const ids = readFile(path.join(this.batchDir(seq), 'ids.bin'));
      for (let i = 0; i + 16 <= ids.length; i += 16) {
        const idb = ids.subarray(i, i + 16);
        if (idb.some(x => x)) this.ids.set(b58encode(idb), { seq, index: i / 16 });
      }
      if (seq >= this.nextSeq) this.nextSeq = seq + 1n;
    }
    const last = seqs[seqs.length - 1];
    if (last !== undefined && !fs.existsSync(path.join(this.batchDir(last), 'head.json'))) {
      // An open batch left by a restart. Grade B keeps its key, so it reloads and closes it at once (promises stay valid).
      // Grade A cannot: the key died with the boot; those promises become provable faults by design (SPEC §4).
      const b = loadBatch(this.batchDir(last));
      const d = this.batchDir(last);
      fs.truncateSync(path.join(d, 'leaves.bin'), 32 * b.leaves.length);
      fs.truncateSync(path.join(d, 'promises.bin'), 64 * b.leaves.length);
      fs.truncateSync(path.join(d, 'receipts.bin'), b.receipts.reduce((s, r) => s + 2 + r.length, 0));
      fs.truncateSync(path.join(d, 'issue.bin'), 8 * b.leaves.length);
      fs.truncateSync(path.join(d, 'ids.bin'), 16 * b.leaves.length);
      if (this.notary.grade === 'B' && b.leaves.length) {
        this.open = { seq: last, ...b, fds: openFds(this.batchDir(last)) };
        this.close();
      } else if (!b.leaves.length) fs.rmSync(this.batchDir(last), { recursive: true, force: true });
    }
  }

  startBatch(issueSlot) {
    const seq = this.nextSeq++;
    const d = this.batchDir(seq);
    fs.mkdirSync(d, { recursive: true });
    this.open = { seq, leaves: [], receipts: [], promises: [], issues: [], ids: [], firstIssueSlot: issueSlot, firstAfterSlot: null, lastAfterSlot: null, fds: openFds(d) };
  }

  /**
   * Assign (seq, index) and append. `fields` is a Receipt without notary/batch_seq/leaf_index; `issueSlot` is the clock's slot now
   * (never below after_slot). Returns the sealed leaf with its promise.
   */
  append(fields, { id, published, issueSlot } = {}) {
    const after = BigInt(fields.after_slot);
    let issue = BigInt(issueSlot ?? after);
    if (issue < after) issue = after;
    if (this.open && (this.open.leaves.length >= this.maxLeaves || issue >= this.open.firstIssueSlot + this.batchSlots)) this.close();
    if (!this.open) this.startBatch(issue);
    const o = this.open;
    const index = o.leaves.length;
    const receipt = { ...fields, version: 1, notary: this.notary.pub, batch_seq: o.seq, leaf_index: index };
    const bytes = encodeReceipt(receipt);
    const leaf = leafOf(bytes);
    const promise = this.notary.sign(promiseMessage({ programId: this.notary.programId, notary: this.notary.pub, seq: o.seq, index, leaf, issueSlot: issue }));
    const idBytes = id ? b58decode(id) : Buffer.alloc(16);
    if (idBytes.length !== 16) throw Error('log: id must be 16 bytes');
    const len = Buffer.alloc(2); len.writeUInt16LE(bytes.length);
    const ib = Buffer.alloc(8); ib.writeBigUInt64LE(issue);
    // group commit: appends of one event-loop turn are written and fdatasynced together; the caller hands out the promise only
    // after `durable` resolves (a crash before that loses only promises nobody received)
    const q = o.pending ??= { leaves: [], receipts: [], promises: [], issue: [], ids: [], published: [], waiters: [] };
    q.leaves.push(leaf); q.receipts.push(len, bytes); q.promises.push(promise); q.issue.push(ib); q.ids.push(idBytes);
    if (published) q.published.push(JSON.stringify({ index, ...published }) + '\n');
    const durable = new Promise((resolve, reject) => q.waiters.push({ resolve, reject }));
    if (!this.flushScheduled) { this.flushScheduled = true; setImmediate(() => { this.flushScheduled = false; this.flush(); }); }
    o.leaves.push(leaf); o.receipts.push(bytes); o.promises.push(promise); o.issues.push(issue); o.ids.push(idBytes);
    if (o.firstAfterSlot === null || after < o.firstAfterSlot) o.firstAfterSlot = after;
    if (o.lastAfterSlot === null || after > o.lastAfterSlot) o.lastAfterSlot = after;
    if (id) this.ids.set(id, { seq: o.seq, index });
    return { seq: o.seq, index, leaf, promise, issueSlot: issue, receiptBytes: bytes, durable };
  }

  /**
   * Write and fdatasync everything queued for a batch (one write and one sync per file, off the event loop on libuv's pool), then
   * release the waiters. Flushes of one batch run strictly in order (a chain), so the files stay in index order.
   */
  flush(o = this.open) {
    if (!o) return Promise.resolve();
    const q = o.pending;
    if (q) {
      o.pending = null;
      o.chain = (o.chain || Promise.resolve()).then(async () => {
        if (o.broken) throw o.broken;
        await writeAll(o.fds.leaves, Buffer.concat(q.leaves));
        await writeAll(o.fds.receipts, Buffer.concat(q.receipts));
        await writeAll(o.fds.promises, Buffer.concat(q.promises));
        await writeAll(o.fds.issue, Buffer.concat(q.issue));
        await writeAll(o.fds.ids, Buffer.concat(q.ids));
        if (q.published.length) await fs.promises.appendFile(path.join(this.batchDir(o.seq), 'published.jsonl'), q.published.join(''));
        await Promise.all(Object.values(o.fds).map(fd => new Promise((res, rej) => fs.fdatasync(fd, e => (e ? rej(e) : res())))));
      }).then(() => { for (const w of q.waiters) w.resolve(); }, e => { o.broken = e; for (const w of q.waiters) w.reject(e); });
    }
    return o.chain || Promise.resolve();
  }

  /** Close the open batch: after its last flush, sign the head and write head.json (atomically). Returns the head (a promise). */
  close() {
    const o = this.open;
    if (!o) return Promise.resolve(null);
    this.open = null;
    this.flush(o);
    o.closing = (o.chain || Promise.resolve()).then(() => {
      for (const fd of Object.values(o.fds)) fs.closeSync(fd);
      if (o.broken) throw Error('log: batch ' + o.seq + ' has a failed write; no head is signed for it');
      const root = merkleRoot(o.leaves);
      const sig = this.notary.sign(headMessage({ programId: this.notary.programId, notary: this.notary.pub, seq: o.seq, size: o.leaves.length, root, firstAfterSlot: o.firstAfterSlot, lastAfterSlot: o.lastAfterSlot }));
      const json = {
        v: 1, notary: this.notary.pubB58, seq: String(o.seq), size: o.leaves.length, root: root.toString('hex'),
        first_after_slot: String(o.firstAfterSlot), last_after_slot: String(o.lastAfterSlot), head_sig: sig.toString('hex'),
      };
      const d = this.batchDir(o.seq);
      const tmp = path.join(d, 'head.json.tmp');
      fs.writeFileSync(tmp, JSON.stringify(json, null, 1) + '\n');
      const fd = fs.openSync(tmp, 'r'); fs.fsyncSync(fd); fs.closeSync(fd);
      fs.renameSync(tmp, path.join(d, 'head.json'));
      this.closedCache.set(o.seq, { leaves: o.leaves, receipts: o.receipts, promises: o.promises, issues: o.issues, head: json });
      if (this.closedCache.size > 8) this.closedCache.delete(this.closedCache.keys().next().value);
      this.onClose?.(json);
      return json;
    });
    o.closing.catch(() => {});
    this.closing.add(o);
    o.closing.finally(() => this.closing.delete(o));
    return o.closing;
  }

  /** Close the batch when its slot window has passed (called by the clock). */
  tick(currentSlot) {
    if (this.open && this.open.leaves.length && BigInt(currentSlot) >= this.open.firstIssueSlot + this.batchSlots) this.close();
  }

  /** Grade A: the quote and event log go next to the batches for witnesses (CONTRACT §5); Grade B writes platform "none". */
  writeAttestation() {
    const d = path.join(this.base, 'attestation');
    fs.mkdirSync(d, { recursive: true });
    const a = this.notary.attestation;
    fs.writeFileSync(path.join(d, 'platform'), a ? a.platform.toLowerCase() : 'none');
    if (a) {
      fs.writeFileSync(path.join(d, 'quote.bin'), a.quote);
      if (a.events) fs.writeFileSync(path.join(d, 'event_log.json'), JSON.stringify(a.events));
    }
  }

  /** Wait for every batch being closed (shutdown, tests). */
  async settled() { if (this.open) await this.flush(this.open); await Promise.allSettled([...this.closing].map(o => o.closing)); }

  batch(seq) {
    seq = BigInt(seq);
    if (this.open && this.open.seq === seq) return { ...this.open, head: null };
    if (this.closedCache.has(seq)) return this.closedCache.get(seq);
    for (const o of this.closing) if (o.seq === seq) return { ...o, head: null };
    const d = this.batchDir(seq);
    if (!fs.existsSync(d)) return null;
    const b = loadBatch(d);
    if (b.head) { this.closedCache.set(seq, b); if (this.closedCache.size > 8) this.closedCache.delete(this.closedCache.keys().next().value); }
    return b;
  }

  /** The receipt view for GET /r/:id. */
  lookup(id) {
    const loc = this.ids.get(id);
    if (!loc) return null;
    const b = this.batch(loc.seq);
    if (!b) return null;
    const bytes = b.receipts[loc.index];
    const view = {
      id, notary: this.notary.pubB58, grade: this.notary.grade, seq: String(loc.seq), index: loc.index,
      leaf: b.leaves[loc.index].toString('hex'), promise_sig: b.promises[loc.index].toString('hex'), issue_slot: String(b.issues[loc.index]),
      program_id: b58encode(this.notary.programId), receipt_hex: bytes.toString('hex'),
      receipt: jsonReceipt(decodeReceipt(bytes)), status: b.head ? 'closed' : 'promised', head: b.head || null, proof: null,
      // audit AP-10: say what the response commit covers
      response_commit_covers: (decodeReceipt(bytes).flags & 1)
        ? 'the stream assembled into the provider\'s non-streaming shape (CONTRACT §4), not the raw stream bytes'
        : 'the answer body as received (strict JSON parsed, RFC 8785; non-JSON as base64), CONTRACT §4',
    };
    if (b.head) view.proof = { index: loc.index, size: b.leaves.length, path: merkleProof(b.leaves, loc.index).map(x => x.toString('hex')) };
    return view;
  }
}

export function jsonReceipt(r) {
  const o = {};
  for (const [k, v] of Object.entries(r)) o[k] = Buffer.isBuffer(v) ? v.toString('hex') : v;
  return o;
}

function openFds(d) {
  return {
    leaves: fs.openSync(path.join(d, 'leaves.bin'), 'a'),
    receipts: fs.openSync(path.join(d, 'receipts.bin'), 'a'),
    promises: fs.openSync(path.join(d, 'promises.bin'), 'a'),
    issue: fs.openSync(path.join(d, 'issue.bin'), 'a'),
    ids: fs.openSync(path.join(d, 'ids.bin'), 'a'),
  };
}

async function writeAll(fd, buf) {
  let o = 0;
  while (o < buf.length) o += await new Promise((res, rej) => fs.write(fd, buf, o, buf.length - o, null, (e, n) => (e ? rej(e) : res(n))));
}

function readFile(f) { try { return fs.readFileSync(f); } catch { return Buffer.alloc(0); } }

/** Load a batch directory; a torn tail (crash mid-append) is cut to the last complete leaf present in all three files. */
export function loadBatch(d) {
  const rd = f => { try { return fs.readFileSync(path.join(d, f)); } catch { return Buffer.alloc(0); } };
  const lb = rd('leaves.bin'), rb = rd('receipts.bin'), pb = rd('promises.bin'), ib = rd('issue.bin'), idb = rd('ids.bin');
  const receipts = [];
  for (let o = 0; o + 2 <= rb.length;) {
    const n = rb.readUInt16LE(o);
    if (o + 2 + n > rb.length) break;
    receipts.push(Buffer.from(rb.subarray(o + 2, o + 2 + n)));
    o += 2 + n;
  }
  const count = Math.min(Math.floor(lb.length / 32), receipts.length, Math.floor(pb.length / 64), Math.floor(ib.length / 8), Math.floor(idb.length / 16));
  const leaves = [], promises = [], issues = [], ids = [];
  let first = null, last = null;
  for (let i = 0; i < count; i++) {
    leaves.push(Buffer.from(lb.subarray(i * 32, i * 32 + 32)));
    promises.push(Buffer.from(pb.subarray(i * 64, i * 64 + 64)));
    issues.push(ib.readBigUInt64LE(i * 8));
    ids.push(Buffer.from(idb.subarray(i * 16, i * 16 + 16)));
    const after = BigInt(decodeReceipt(receipts[i]).after_slot);
    if (first === null || after < first) first = after;
    if (last === null || after > last) last = after;
  }
  receipts.length = count;
  let head = null;
  try { head = JSON.parse(fs.readFileSync(path.join(d, 'head.json'), 'utf8')); } catch { head = null; }
  return { leaves, receipts, promises, issues, ids, head, firstAfterSlot: first, lastAfterSlot: last, firstIssueSlot: issues.length ? issues.reduce((a, b) => (b < a ? b : a)) : 0n };
}
