/* The chain side of the log: PDAs, the BatchLog ring (raw layout, program/src/log.rs), the instructions the verifier part
   sends (post_batch, fold_epoch, register_witness, cosign, vouch_notary, prove_omission, prove_late, prove_equivocation),
   sending with retries. No account scans anywhere (Agave 5.0): every account is derived or named by an event. */
import fs from 'node:fs';
import web3 from '@solana/web3.js';
import { IdlCoder } from './idl.mjs';
import { b58, fromB58, u64le, readU32, readU64 } from './bytes.mjs';

const { Connection, PublicKey, Transaction, TransactionInstruction, Ed25519Program, ComputeBudgetProgram, SystemProgram, Keypair } = web3;
export { web3 };
export const INSTRUCTIONS_SYSVAR = new PublicKey('Sysvar1nstructions1111111111111111111111111');
export const SLOT_HASHES_SYSVAR = new PublicKey('SysvarS1otHashes111111111111111111111111111');
/** the program's slot_hash_from (ext.rs): the hash of the oldest held slot ≥ target, or null while no held slot reaches it */
export function slotHashFrom(d, target) {
  const data = Uint8Array.from(d);
  const t = BigInt(target);
  const n = Math.min(Number(readU64(data, 0)), Math.floor((data.length - 8) / 40));
  let found = null;
  for (let i = 0; i < n; i++) {
    const at = 8 + 40 * i, s = readU64(data, at);
    if (s < t) return found;
    found = data.slice(at + 8, at + 40);
    if (s === t) return found;
  }
  return null;
}
const pk = v => (v instanceof PublicKey ? v : new PublicKey(typeof v === 'string' ? v : Uint8Array.from(v)));
const enc = s => Buffer.from(s);

/** the committed IDL (program/idl), else the last build's (program/target/idl) */
export function loadIdl(path) {
  const tries = path ? [path] : [new URL('../../program/idl/apostille.json', import.meta.url), new URL('../../program/target/idl/apostille.json', import.meta.url)];
  for (const p of tries) { try { return JSON.parse(fs.readFileSync(p, 'utf8')); } catch (e) { if (path) throw e; } }
  throw new Error('no program IDL (program/idl/apostille.json): build the program first');
}
export const keypairFromFile = f => Keypair.fromSecretKey(Uint8Array.from(JSON.parse(fs.readFileSync(f, 'utf8'))));

/* BatchLog raw layout */
const LOG_HEADER = 64, ENTRY_LEN = 96, CENTRY_LEN = 120, COSIGN_SLOTS = 16;
export function parseBatchLog(d) {
  const data = Uint8Array.from(d);
  const notary = b58(data.slice(8, 40));
  const ring = readU32(data, 40), cring = readU32(data, 44);
  const ringAt = 8 + LOG_HEADER, cringAt = ringAt + ring * ENTRY_LEN;
  const entry = seq => {
    const at = ringAt + Number(BigInt(seq) % BigInt(ring)) * ENTRY_LEN;
    const e = { seq: readU64(data, at), root: data.slice(at + 8, at + 40), size: readU32(data, at + 40), cosigns: data[at + 44], posted: data[at + 45] === 1, posted_slot: readU64(data, at + 48), signers_hash: data.slice(at + 56, at + 88), bond_sum: readU64(data, at + 88) };
    return e.posted && e.seq === BigInt(seq) ? e : null;
  };
  /** the raw cosign entry in the ring slot batch `seq` will reuse (whatever older batch sits there) */
  const cosignSlot = seq => {
    const at = cringAt + Number(BigInt(seq) % BigInt(cring)) * CENTRY_LEN;
    return { seq: readU64(data, at), n: data[at + 72], earned: data[at + 73], budget: readU64(data, at + 80) };
  };
  const cosigners = seq => {
    const at = cringAt + Number(BigInt(seq) % BigInt(cring)) * CENTRY_LEN;
    if (readU64(data, at) !== BigInt(seq)) return null;
    const n = data[at + 72];
    return { n, earned: data[at + 73], signers: Array.from({ length: Math.min(n, COSIGN_SLOTS) }, (_, i) => readU32(data, at + 8 + 4 * i)),
      budget: readU64(data, at + 80), seed: data.slice(at + 88, at + 120) };
  };
  return { notary, ring, cring, entry, cosigners, cosignSlot };
}

export class Chain {
  constructor({ rpc, programId, idl = loadIdl(), commitment = 'confirmed', log = () => {} }) {
    this.urls = (Array.isArray(rpc) ? rpc : String(rpc).split(',')).map(s => s.trim()).filter(Boolean);
    this.conns = this.urls.map(u => new Connection(u, { commitment }));
    this.conn = this.conns[0];
    this.program = pk(programId || idl.address);
    this.coder = new IdlCoder({ ...idl, address: this.program.toBase58() });
    this.commitment = commitment;
    this.log = log;
  }

  pda(...seeds) { return PublicKey.findProgramAddressSync(seeds.map(s => (typeof s === 'string' ? enc(s) : s instanceof PublicKey ? s.toBuffer() : Buffer.from(s))), this.program)[0]; }
  get configPda() { return this.pda('config'); }
  /** A2-09: the cluster domain every signed message carries (Config.domain, set at init_config to the genesis hash) */
  async domain() {
    if (this._domain) return this._domain;
    const c = await this.config();
    if (!c) throw new Error('no Config on this cluster: the domain is unknown');
    return (this._domain = Uint8Array.from(c.domain));
  }
  /** the cluster's genesis hash as 32 bytes (what init_config takes) */
  async genesisDomain() { return fromB58(await this.read(c => c.getGenesisHash()), 32); }
  poolPda(kind) { return this.pda('pool', Uint8Array.of(kind)); }
  notaryPda(key) { return this.pda('notary', pk(key)); }
  witnessPda(key) { return this.pda('witness', pk(key)); }
  epochPda(notary, n) { return this.pda('epoch', pk(notary), u64le(n)); }
  measurementPda(digest) { return this.pda('measurement', Uint8Array.from(digest)); }
  tabPda(owner, id) { return this.pda('tab', pk(owner), u64le(id)); }
  holderPda(owner) { return this.pda('holder', pk(owner)); }

  /** one read that falls back across the RPC list */
  async read(f) {
    let last;
    for (const c of this.conns) { try { return await f(c); } catch (e) { last = e; } }
    throw last;
  }
  async slot() { return this.read(c => c.getSlot(this.commitment)); }
  async info(addr) { return this.read(c => c.getAccountInfo(pk(addr), this.commitment)); }
  async decoded(name, addr) {
    const a = await this.info(addr);
    if (!a || !a.owner.equals(this.program)) return null;
    return this.coder.account(name, new Uint8Array(a.data));
  }
  config() { return this.decoded('Config', this.configPda); }
  notary(key) { return this.decoded('Notary', this.notaryPda(key)); }
  witness(key) { return this.decoded('Witness', this.witnessPda(key)); }
  epoch(notary, n) { return this.decoded('Epoch', this.epochPda(notary, n)); }
  measurement(digest) { return this.decoded('Measurement', this.measurementPda(digest)); }
  /** the cosign sample seed of a posted batch: the cosign entry's when a first cosign stored it, else the SlotHashes one (null: wait) */
  async sampleSeed(ring, seq, postedSlot, cosignDelay) {
    const c = ring.cosigners(seq);
    if (c && c.seed.some(x => x)) return c.seed;
    const sh = await this.info(SLOT_HASHES_SYSVAR);
    return sh ? slotHashFrom(sh.data, BigInt(postedSlot) + BigInt(cosignDelay)) : null;
  }
  async batchLog(addr) {
    const a = await this.info(addr);
    if (!a || !a.owner.equals(this.program)) return null;
    return parseBatchLog(a.data);
  }

  ix(name, args, accounts) {
    const { data, keys } = this.coder.instruction(name, args, accounts);
    return new TransactionInstruction({ programId: this.program, data: Buffer.from(data), keys: keys.map(k => ({ ...k, pubkey: pk(k.pubkey) })) });
  }

  /** sends, confirms, retries on expired blockhashes; returns the signature. `signers[0]` pays unless feePayer is given. */
  async send(ixs, signers, { feePayer = signers[0].publicKey, cu = 0, tries = 4 } = {}) {
    let last;
    for (let t = 0; t < tries; t++) {
      try {
        const { blockhash, lastValidBlockHeight } = await this.conn.getLatestBlockhash(this.commitment);
        const tx = new Transaction({ feePayer: pk(feePayer), blockhash, lastValidBlockHeight });
        if (cu) tx.add(ComputeBudgetProgram.setComputeUnitLimit({ units: cu }));
        tx.add(...ixs);
        tx.sign(...signers);
        const sig = await this.conn.sendRawTransaction(tx.serialize(), { skipPreflight: false, preflightCommitment: this.commitment });
        const r = await this.conn.confirmTransaction({ signature: sig, blockhash, lastValidBlockHeight }, this.commitment);
        if (r.value.err) throw Object.assign(new Error(`transaction failed: ${JSON.stringify(r.value.err)}`), { sig, chainErr: r.value.err });
        return sig;
      } catch (e) {
        last = e;
        const msg = String(e.message || e);
        if (e.chainErr || /custom program error|Error Code|already in use|insufficient/i.test(msg + JSON.stringify(e.logs || ''))) throw this.named(annotate(e));
        await new Promise(r => setTimeout(r, 400 * (t + 1)));
      }
    }
    throw this.named(annotate(last));
  }

  /** the program's error name for a failed transaction (from the logs, or the custom code through the IDL) */
  named(e) {
    if (!e.code) {
      const n = e.chainErr?.InstructionError?.[1]?.Custom ?? Number.parseInt(/custom program error: (0x[0-9a-f]+)/i.exec(String(e.message))?.[1] ?? 'NaN');
      const hit = Number.isFinite(n) && (this.coder.idl.errors || []).find(x => x.code === n);
      if (hit) { e.code = hit.name; e.message = `${hit.name}: ${e.message}`; }
    }
    return e;
  }

  /* ---- the instructions this part sends ---- */

  /** does post_batch take the signed head through the Ed25519 precompile (no notary signature on the transaction)? */
  get postBatchByHead() {
    const ix = this.coder.ix.get('post_batch');
    return !!ix && JSON.stringify(ix.accounts).includes('"instructions"');
  }
  get postBatchNeedsNotary() {
    const ix = this.coder.ix.get('post_batch');
    return !!ix?.accounts?.find(a => a.name === 'key' && a.signer);
  }
  /** post_batch for a closed head (+ its Ed25519 instruction when the program authenticates the head that way) */
  postBatchIxs({ payer, notary, head, headMessage, batchLog }) {
    const ix = this.ix('post_batch', { seq: BigInt(head.seq), root: Uint8Array.from(head.root), size: head.size, first_after_slot: BigInt(head.first_after_slot), last_after_slot: BigInt(head.last_after_slot) },
      { key: pk(notary), payer: payer ? pk(payer) : pk(notary), config: this.configPda, notary: this.notaryPda(notary), batch_log: pk(batchLog), instructions: INSTRUCTIONS_SYSVAR });
    return this.postBatchByHead ? [Chain.ed25519(pk(notary).toBytes(), headMessage, head.head_sig), ix] : [ix];
  }
  foldEpochIx({ payer, notary, n, batchLog }) {
    return this.ix('fold_epoch', { n: BigInt(n) }, { payer: pk(payer), config: this.configPda, notary: this.notaryPda(notary), batch_log: pk(batchLog), epoch: this.epochPda(notary, n), system_program: SystemProgram.programId });
  }
  /** the witness key pays its bond (>= params.witness_bond) into its Witness account */
  registerWitnessIx({ key, owner, bond }) {
    return this.ix('register_witness', { owner: pk(owner), bond: BigInt(bond) }, { key: pk(key), owner_account: pk(owner), config: this.configPda, witness: this.witnessPda(key), system_program: SystemProgram.programId });
  }
  cosignIx({ witness, notary, seq, receipt, proof, batchLog }) {
    return this.ix('cosign', { seq: BigInt(seq), receipt: Uint8Array.from(receipt), proof: proof.map(p => Uint8Array.from(p)) },
      { key: pk(witness), config: this.configPda, witness: this.witnessPda(witness), notary: this.notaryPda(notary), batch_log: pk(batchLog), witness_pool: this.poolPda(1), slot_hashes: SLOT_HASHES_SYSVAR });
  }
  /** permissionless once the notice ran out (Grade A also needs its active Measurement) */
  activateNotaryIx({ notary, measurement = null }) {
    const m = measurement && Uint8Array.from(measurement).some(x => x) ? this.measurementPda(measurement) : null;
    return this.ix('activate_notary', {}, { config: this.configPda, notary: this.notaryPda(notary), measurement: m });
  }
  /** A2-04/A2-16: the notary's signed cumulative reservation on a tab (Ed25519 instruction over the 131 B message first); any payer */
  reserveIxs({ notary, tab, reserved, msg, sig }) {
    return [Chain.ed25519(pk(notary).toBytes(), msg, sig),
      this.ix('reserve', { reserved: BigInt(reserved) }, { config: this.configPda, notary: this.notaryPda(notary), tab: pk(tab), instructions: INSTRUCTIONS_SYSVAR })];
  }
  /** the stable read-only view of a notary (NotaryStatus v1, return data of `notary_status`), by simulation */
  async notaryStatus(notary, payer) {
    const { blockhash } = await this.conn.getLatestBlockhash(this.commitment);
    const tx = new Transaction({ feePayer: pk(payer), recentBlockhash: blockhash }).add(this.ix('notary_status', {}, { notary: this.notaryPda(notary) }));
    const r = (await this.conn.simulateTransaction(tx)).value;
    if (r.err || !r.returnData) throw new Error(`notary_status: ${JSON.stringify(r.err)}`);
    const raw = new Uint8Array(Buffer.from(r.returnData.data[0], 'base64'));
    return { raw, ...this.coder.decode({ defined: { name: 'NotaryStatus' } }, raw, 0)[0] };
  }
  /** A2-16: frees a faulted (or retired past retire_settle_slots) notary's meter slot on a tab; permissionless */
  freeMeterIx({ notary, tab }) {
    return this.ix('free_meter', {}, { config: this.configPda, notary: this.notaryPda(notary), tab: pk(tab) });
  }
  vouchNotaryIx({ witness, notary }) {
    return this.ix('vouch_notary', {}, { key: pk(witness), config: this.configPda, witness: this.witnessPda(witness), notary: this.notaryPda(notary) });
  }
  /** `epoch` = the Epoch account of a batch that left the ring (with `old`), else null */
  faultAccounts({ prover, recipient, notary, batchLog, epoch = null }) {
    return { prover: pk(prover), recipient: pk(recipient), config: this.configPda, notary: this.notaryPda(notary), batch_log: pk(batchLog), fidelity: this.poolPda(2), instructions: INSTRUCTIONS_SYSVAR, epoch: epoch ? pk(epoch) : null };
  }
  /** FZ-10: a batch out of the ring, shown through its folded epoch: {root, size, posted_slot, cosigns, signers_hash, path} or null */
  static oldArg(old) {
    return old ? { root: Uint8Array.from(old.root), size: old.size, posted_slot: BigInt(old.posted_slot), cosigns: old.cosigns, signers_hash: Uint8Array.from(old.signers_hash), path: old.path.map(p => Uint8Array.from(p)) } : null;
  }
  /** Ed25519 precompile instruction in the exact layout the program accepts (program/src/ext.rs) */
  static ed25519(publicKey, message, signature) {
    return Ed25519Program.createInstructionWithPublicKey({ publicKey: Uint8Array.from(publicKey), message: Uint8Array.from(message), signature: Uint8Array.from(signature) });
  }
  /** the promise's (seq, index, leaf, issue_slot) as the program reads them; the Ed25519 instruction over the 135 B promise first */
  proveOmissionIxs({ prover, recipient, notary, batchLog, seq, index, leaf, issueSlot, other, proof, promiseMsg, promiseSig, old = null, epoch = null }) {
    return [Chain.ed25519(pk(notary).toBytes(), promiseMsg, promiseSig),
      this.ix('prove_omission', { seq: BigInt(seq), index, leaf: Uint8Array.from(leaf), issue_slot: BigInt(issueSlot), other: Uint8Array.from(other), proof: proof.map(p => Uint8Array.from(p)), old: Chain.oldArg(old) }, this.faultAccounts({ prover, recipient, notary, batchLog, epoch }))];
  }
  proveLateIxs({ prover, recipient, notary, batchLog, seq, index, leaf, issueSlot, promiseMsg, promiseSig, old = null, epoch = null }) {
    return [Chain.ed25519(pk(notary).toBytes(), promiseMsg, promiseSig),
      this.ix('prove_late', { seq: BigInt(seq), index, leaf: Uint8Array.from(leaf), issue_slot: BigInt(issueSlot), old: Chain.oldArg(old) }, this.faultAccounts({ prover, recipient, notary, batchLog, epoch }))];
  }
  /** heads: [{size, root, first_after_slot, last_after_slot, msg, sig}] one (against the chain) or two */
  proveEquivocationIxs({ prover, recipient, notary, batchLog, seq, heads, old = null, epoch = null }) {
    const h = x => ({ size: x.size, root: Uint8Array.from(x.root), first_after_slot: BigInt(x.first_after_slot), last_after_slot: BigInt(x.last_after_slot) });
    const [a, b] = heads;
    return [...heads.map(x => Chain.ed25519(pk(notary).toBytes(), x.msg, x.sig)),
      this.ix('prove_equivocation', { seq: BigInt(seq), a: h(a), b: b ? h(b) : null, old: Chain.oldArg(old) }, this.faultAccounts({ prover, recipient, notary, batchLog, epoch }))];
  }

  /** a confirmed transaction with logs (maxSupportedTransactionVersion: 1, the Agave rule) */
  tx(sig) { return this.read(c => c.getTransaction(sig, { commitment: this.commitment, maxSupportedTransactionVersion: 1 })); }

  /** program events in a transaction's logs, in order */
  events(logs) {
    const out = [];
    let depth = 0;
    const stack = [];
    for (const l of logs || []) {
      let m;
      if ((m = /^Program (\S+) invoke \[(\d+)\]/.exec(l))) { stack.push(m[1]); depth = Number(m[2]); continue; }
      if (/^Program (\S+) (success|failed)/.test(l)) { stack.pop(); continue; }
      if ((m = /^Program data: (.+)$/.exec(l)) && stack[stack.length - 1] === this.program.toBase58()) {
        const ev = this.coder.event(new Uint8Array(Buffer.from(m[1], 'base64')));
        if (ev) out.push({ ...ev, depth, caller: stack.length > 1 ? stack[stack.length - 2] : null });
      }
    }
    return out;
  }
}

function annotate(e) {
  if (!e) return new Error('send failed');
  const logs = e.logs || e.transactionLogs || [];
  const code = /Error Code: (\w+)/.exec(logs.join('\n') + String(e.message))?.[1];
  if (code) e.code = code;
  return e;
}
export { fromB58, PublicKey, Keypair };
