// The audit's chain world: the program's quick build on the audit validator (audit/chain/chain.sh), driven through the verifier
// part's IDL coder and sender (log/lib/chain.mjs) and the program part's reference encoder (program/lib/bytes.mjs). Every proof test
// builds what it needs from here; nothing in here decides whether a finding is open.
import fs from 'node:fs';
import crypto from 'node:crypto';
import { Chain, web3 } from '../../log/lib/chain.mjs';
import * as B from '../../program/lib/bytes.mjs';

const { Keypair, PublicKey, SystemProgram, LAMPORTS_PER_SOL, TransactionInstruction } = web3;
export { B, web3, Keypair, PublicKey };

export const RUN = process.env.APOSTILLE_AUDIT_RUN || '/Users/artem/Desktop/sol/scratchpad/apostille-audit/run';
export const RPC = process.env.APOSTILLE_AUDIT_RPC || 'http://127.0.0.1:42899';
const LOADER = new PublicKey('BPFLoaderUpgradeab1e11111111111111111111111');
const kpFile = f => Keypair.fromSecretKey(Uint8Array.from(JSON.parse(fs.readFileSync(f, 'utf8'))));

/** batch_log_space() of the quick build, read from state.rs so a layout change does not silently break the suite */
function logSpace() {
  const s = fs.readFileSync(`${RUN}/state.rs`, 'utf8');
  const grab = re => { const m = re.exec(s); if (!m) throw new Error(`state.rs layout changed: ${re}`); return Number(m[1]); };
  // the quick build's value: the cfg line that turns on with `quick` (cfg(feature = "quick") or cfg(all(feature = "quick", ...)))
  const q = name => grab(new RegExp(`#\\[cfg\\((?:all\\()?feature = "quick"[^\\]]*\\]\\s*pub const ${name}: usize = (\\d+)`));
  const c = name => grab(new RegExp(`pub const ${name}: usize = (\\d+)`));
  return 8 + c('LOG_HEADER') + q('RING') * c('ENTRY_LEN') + q('CRING') * c('CENTRY_LEN');
}

/** a notary key usable both as a Solana signer and for raw Ed25519 messages */
export function notaryKey(seed = crypto.randomBytes(32)) {
  const k = B.keyFromSeed(seed);
  return { ...k, kp: Keypair.fromSecretKey(Uint8Array.from(k.secretKey)), pk: new PublicKey(k.publicKey) };
}

export async function world() {
  const idl = JSON.parse(fs.readFileSync(`${RUN}/apostille.json`, 'utf8'));
  const chain = new Chain({ rpc: RPC, idl });
  const W = { chain, idl, program: chain.program, admin: kpFile(`${RUN}/authority.json`) };
  const conn = chain.conn;
  W.domain = new PublicKey(await conn.getGenesisHash()).toBuffer(); // audit2 A2-09: Config.domain = genesis hash
  W.slot = () => conn.getSlot('confirmed');
  W.waitSlot = async s => { while ((await W.slot()) < s) await new Promise(r => setTimeout(r, 120)); };
  W.fund = async (pubkey, sol = 10) => { const sig = await conn.requestAirdrop(new PublicKey(pubkey), sol * LAMPORTS_PER_SOL); await conn.confirmTransaction(sig, 'confirmed'); };
  W.kp = async (sol = 5) => { const k = Keypair.generate(); if (sol) await W.fund(k.publicKey, sol); return k; };
  W.lamports = a => conn.getBalance(new PublicKey(a), 'confirmed');
  W.send = (ixs, signers, o) => chain.send(ixs, signers, o);
  /** {ok, err, code, logs} instead of a throw */
  W.try = async (ixs, signers, o) => {
    try { const sig = await chain.send(ixs, signers, { tries: 2, ...o }); return { ok: true, sig }; } catch (e) {
      const logs = e.logs || e.transactionLogs || [];
      const text = String(e.message) + JSON.stringify(logs);
      const m = /Error Code: (\w+)/.exec(text);
      return { ok: false, err: e.message, code: m ? m[1] : null, logs };
    }
  };
  W.ed = (pub, msg, sig) => web3.Ed25519Program.createInstructionWithPublicKey({ publicKey: Uint8Array.from(pub), message: Uint8Array.from(msg), signature: Uint8Array.from(sig) });
  W.pool = k => chain.poolPda(k); // 1 witness, 2 fidelity, 3 treasury
  W.config = () => chain.config();
  W.notary = key => chain.notary(key);

  /** init_config once per chain, then fast windows inside the hard caps */
  W.init = async () => {
    await W.fund(W.admin.publicKey, 50);
    if (!(await chain.config())) {
      const programData = PublicKey.findProgramAddressSync([W.program.toBuffer()], LOADER)[0];
      const r = await W.try([chain.ix('init_config', { domain: W.domain }, { admin: W.admin.publicKey, config: chain.configPda, witness_pool: W.pool(1), fidelity: W.pool(2), treasury: W.pool(3), program_data: programData, system_program: SystemProgram.programId })], [W.admin]);
      if (!r.ok) throw Object.assign(new Error(`init_config failed: ${r.code || r.err}`), r);
    }
    return W.config();
  };
  W.setParams = async over => {
    const c = await W.config();
    const params = { ...c.params, ...over };
    const r = await W.try([chain.ix('set_params', { params }, { admin: W.admin.publicKey, config: chain.configPda })], [W.admin]);
    if (!r.ok) throw Object.assign(new Error(`set_params failed: ${r.code || r.err}`), r);
    return params;
  };

  /** propose + activate a Grade B (or given grade) notary; returns its key and BatchLog address */
  W.newNotary = async ({ grade = 0, key = notaryKey(), opsPayer } = {}) => {
    const space = logSpace();
    const log = Keypair.generate();
    const rent = await conn.getMinimumBalanceForRentExemption(space);
    const create = SystemProgram.createAccount({ fromPubkey: W.admin.publicKey, newAccountPubkey: log.publicKey, lamports: rent, space, programId: W.program });
    const propose = chain.ix('propose_notary', { key: key.pk, grade, measurement: Buffer.alloc(32), quote_hash: Buffer.alloc(32), ops_payer: (opsPayer || W.admin.publicKey) },
      { admin: W.admin.publicKey, config: chain.configPda, notary: chain.notaryPda(key.pk), batch_log: log.publicKey, measurement: null, system_program: SystemProgram.programId });
    const r = await W.try([create, propose], [W.admin, log]);
    if (!r.ok) throw Object.assign(new Error(`propose_notary failed: ${r.code || r.err}`), r);
    const n = await W.notary(key.pk);
    await W.waitSlot(Number(n.activate_after_slot));
    const a = await W.try([chain.ix('activate_notary', {}, { config: chain.configPda, notary: chain.notaryPda(key.pk), measurement: null })], [W.admin]);
    if (!a.ok) throw Object.assign(new Error(`activate_notary failed: ${a.code || a.err}`), a);
    return { key, batchLog: log.publicKey, pda: chain.notaryPda(key.pk) };
  };

  /** receipts for one batch of notary N; `over(i)` changes fields */
  W.receipts = (N, seq, n, { afterSlot, over = () => ({}) } = {}) => Array.from({ length: n }, (_, i) => B.encodeReceipt({
    version: 1, notary: N.key.pk, batch_seq: seq, leaf_index: i, provider_id: 1, endpoint_id: 1, model_requested: 'claude-haiku-5-5', model_reported: 'claude-haiku-5-5',
    request_commit: Buffer.alloc(32, 1), response_commit: Buffer.alloc(32, 2), usage_in: 1, usage_out: 1, provider_request_id_hash: Buffer.alloc(32, 3),
    tls_spki_hash: Buffer.alloc(32, 4), after_blockhash: Buffer.alloc(32, 5), after_slot: afterSlot, t_start_ms: 1, t_end_ms: 2, tab: Buffer.alloc(32), flags: 2, ...over(i),
  }));
  W.promise = (N, seq, index, leaf, issueSlot, programId = W.program, domain = W.domain) => {
    const msg = B.promiseMsg(programId, domain, N.key.pk, seq, index, leaf, issueSlot);
    return { msg, sig: N.key.sign(msg) };
  };
  W.head = (N, seq, size, root, first, last) => {
    const msg = B.headMsg(W.program, W.domain, N.key.pk, seq, size, root, first, last);
    return { msg, sig: N.key.sign(msg), seq, size, root, first, last };
  };
  /** post a batch of receipt bytes; returns {root, leaves, head, res} */
  W.post = async (N, seq, receipts, { payer = W.admin } = {}) => {
    const nt = await W.notary(N.key.pk);
    if (Number(nt.next_seq) > 0) await W.waitSlot(Number(nt.last_post_slot) + Number((await W.config()).params.batch_slots) + 1); // AP-26 spacing
    const leaves = receipts.map(r => B.leafHash(r));
    const root = B.merkleRoot(leaves);
    const afters = receipts.map(r => B.decodeReceipt(r).after_slot).map(BigInt);
    const first = afters.reduce((a, b) => (a < b ? a : b)), last = afters.reduce((a, b) => (a > b ? a : b));
    const head = W.head(N, seq, leaves.length, root, first, last);
    const ix = chain.ix('post_batch', { seq: BigInt(seq), root, size: leaves.length, first_after_slot: first, last_after_slot: last },
      { payer: payer.publicKey, config: chain.configPda, notary: N.pda, batch_log: N.batchLog, instructions: web3.SYSVAR_INSTRUCTIONS_PUBKEY });
    const res = await W.try([W.ed(N.key.publicKey, head.msg, head.sig), ix], [payer]);
    return { root, leaves, head, res };
  };
  /** AP-16 seed: the SlotHashes hash of the oldest slot >= posted_slot + cosign_delay (waits for that slot to pass) */
  W.cosignSeed = async (N, seq) => {
    const cfg = await W.config();
    const e = (await chain.batchLog(N.batchLog)).entry(BigInt(seq));
    const target = BigInt(e.posted_slot) + BigInt(cfg.params.cosign_delay);
    await W.waitSlot(Number(target) + 2);
    const d = (await conn.getAccountInfo(web3.SYSVAR_SLOT_HASHES_PUBKEY, 'confirmed')).data;
    const n = Number(d.readBigUInt64LE(0));
    let found = null;
    for (let i = 0; i < n; i++) { const s = d.readBigUInt64LE(8 + 40 * i); if (s < target) break; found = d.subarray(16 + 40 * i, 48 + 40 * i); if (s === target) break; }
    return found;
  };
  W.cosignIx = (N, k, seq, receipt, proof) => chain.ix('cosign', { seq: BigInt(seq), receipt, proof }, { key: k.publicKey, config: chain.configPda, witness: chain.witnessPda(k.publicKey), notary: N.pda, batch_log: N.batchLog, witness_pool: W.pool(1), slot_hashes: web3.SYSVAR_SLOT_HASHES_PUBKEY });
  W.faultAccounts = (N, prover, recipient) => ({ prover: prover.publicKey, recipient: recipient || prover.publicKey, config: chain.configPda, notary: N.pda, batch_log: N.batchLog, fidelity: W.pool(2), instructions: web3.SYSVAR_INSTRUCTIONS_PUBKEY });
  W.proveOmission = (N, prover, { seq, index, leaf, issueSlot, other, proof, promise }) =>
    W.try([W.ed(N.key.publicKey, promise.msg, promise.sig), chain.ix('prove_omission', { seq: BigInt(seq), index, leaf, issue_slot: BigInt(issueSlot), other, proof }, W.faultAccounts(N, prover))], [prover]);
  W.proveLate = (N, prover, { seq, index, leaf, issueSlot, promise }) =>
    W.try([W.ed(N.key.publicKey, promise.msg, promise.sig), chain.ix('prove_late', { seq: BigInt(seq), index, leaf, issue_slot: BigInt(issueSlot) }, W.faultAccounts(N, prover))], [prover]);
  W.proveEquivocation = (N, prover, seq, a, b) =>
    W.try([W.ed(N.key.publicKey, a.msg, a.sig), ...(b ? [W.ed(N.key.publicKey, b.msg, b.sig)] : []),
      chain.ix('prove_equivocation', { seq: BigInt(seq), a: { size: a.size, root: a.root, first_after_slot: BigInt(a.first), last_after_slot: BigInt(a.last) }, b: b ? { size: b.size, root: b.root, first_after_slot: BigInt(b.first), last_after_slot: BigInt(b.last) } : null }, W.faultAccounts(N, prover))], [prover]);

  /** verify by simulation (read-only): {ok, code, result} with the decoded VerifyResult */
  W.verify = async (N, receipt, proof) => {
    const ix = chain.ix('verify', { receipt, proof, epoch_proof: null }, { config: chain.configPda, notary: N.pda, batch_log: N.batchLog, epoch: null });
    const { blockhash } = await conn.getLatestBlockhash('confirmed');
    const msg = new web3.TransactionMessage({ payerKey: W.admin.publicKey, recentBlockhash: blockhash, instructions: [ix] }).compileToV0Message();
    const vtx = new web3.VersionedTransaction(msg);
    const sim = await conn.simulateTransaction(vtx, { replaceRecentBlockhash: true, sigVerify: false, commitment: 'confirmed' });
    const logs = sim.value.logs || [];
    if (sim.value.err) { const m = /Error Code: (\w+)/.exec(logs.join('\n')); return { ok: false, code: m ? m[1] : JSON.stringify(sim.value.err), logs }; }
    const rd = sim.value.returnData;
    const result = rd ? chain.coder.decode({ defined: { name: 'VerifyResult' } }, new Uint8Array(Buffer.from(rd.data[0], 'base64')), 0)[0] : null;
    return { ok: true, result, logs };
  };
  return W;
}
