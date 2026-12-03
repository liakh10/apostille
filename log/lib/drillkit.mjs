/* Fault drills on a LOCAL chain (never mainnet: the kit refuses any RPC that is not 127.0.0.1/localhost). Used by the e2e run
   (log/test/e2e/drill.mjs) and by the lab hook (log/bin/drill.mjs). Each drill makes its own fresh Grade B notary, bonds it with
   a settled tab, makes it misbehave on purpose, proves the fault on chain and reports who was paid.
     omission      the notary promises leaf L at (seq, i) and posts a batch with another leaf at i; the caller proves it
     equivocation  the notary publishes a signed head and posts another root for the same seq; a witness proves it
     late          the notary issues promises and never posts the batch; after max_merge_slots the caller proves it
   Setup (init_config) needs the program's upgrade authority key: only the verifier's local chain has it (log/test/e2e/chain.sh). */
import fs from 'node:fs';
import path from 'node:path';
import { randomBytes } from 'node:crypto';
import { Chain, loadIdl, web3, keypairFromFile } from './chain.mjs';
import { DirStore } from './store.mjs';
import { SimNotary } from './sim.mjs';
import { Batcher } from './batcher.mjs';
import { assess, prove } from './prove.mjs';
import { headMsg, settleMsg, reserveMsg } from './receipt.mjs';
import { signer, concat, u64le, enc, hex } from './bytes.mjs';

const { Keypair, PublicKey, SystemProgram, LAMPORTS_PER_SOL } = web3;
const sleep = ms => new Promise(r => setTimeout(r, ms));
export const LOG_SPACE = { quick: 8 + 64 + 16 * 96 + 8 * 120, launch: 8 + 64 + 1024 * 96 + 64 * 120 };
export const DRILL_PARAMS = { max_merge_slots: 40n, cosign_window: 40n, epoch_batches: 2, notary_delay: 2n, measurement_delay: 2n, batch_slots: 3n, close_delay: 10n };

export class DrillKit {
  constructor({ rpc, run, idl = null, storeDir = null, build = 'quick', log = () => {} }) {
    if (!/^https?:\/\/(127\.0\.0\.1|localhost)(:\d+)?\/?$/.test(rpc)) throw new Error('drills run on a local validator only');
    this.run = run;
    this.chain = new Chain({ rpc, idl: idl || loadIdl(fs.existsSync(path.join(run, 'apostille.json')) ? path.join(run, 'apostille.json') : undefined) });
    this.conn = this.chain.conn;
    this.program = this.chain.program;
    this.store = new DirStore(storeDir || path.join(run, 'data', 'log'));
    this.logSpace = LOG_SPACE[build];
    this.log = log;
    this.K = Object.fromEntries(['ops', 'user', 'prover', 'crank', 'w1', 'w2', 'w1owner'].map(n => [n, this.key(n)]));
    this.admin = fs.existsSync(path.join(run, 'authority.json')) ? keypairFromFile(path.join(run, 'authority.json')) : null;
  }

  key(name) {
    const f = path.join(this.run, 'keys', `${name}.json`);
    if (!fs.existsSync(f)) { fs.mkdirSync(path.dirname(f), { recursive: true, mode: 0o700 }); fs.writeFileSync(f, JSON.stringify([...Keypair.generate().secretKey]), { mode: 0o600 }); }
    return keypairFromFile(f);
  }
  simKey(kp) { return signer(kp.secretKey); }
  async airdrop(pub, sol) { const sig = await this.conn.requestAirdrop(pub, sol * LAMPORTS_PER_SOL); await this.conn.confirmTransaction(sig, 'confirmed'); }
  async topUp(kp, min = 5) { if ((await this.conn.getBalance(kp.publicKey, 'confirmed')) < min * LAMPORTS_PER_SOL) await this.airdrop(kp.publicKey, 50); }
  async waitSlot(target) { for (;;) { const s = BigInt(await this.chain.slot()); if (s >= BigInt(target)) return s; await sleep(150); } }
  balance(pub) { return this.conn.getBalance(pub, 'confirmed'); }
  /** posts every closed batch of a notary, waiting out the AP-26 spacing; returns the posts */
  async postAll(batcher, want, { timeoutMs = 60000 } = {}) {
    const out = [];
    const t = Date.now();
    while (out.length < want) {
      out.push(...await batcher.step());
      if (out.length < want) { if (Date.now() - t > timeoutMs) throw new Error(`posted ${out.length} of ${want}: ${JSON.stringify(batcher.status.blocked || batcher.status.waiting)}`); await sleep(150); }
    }
    return out;
  }
  /** waits until cosigning a batch posted at `postedSlot` is open and its sample seed is in SlotHashes (AP-16) */
  async cosignOpen(postedSlot) {
    const delay = BigInt(this.params?.cosign_delay ?? (await this.chain.config()).params.cosign_delay);
    await this.waitSlot(BigInt(postedSlot) + delay + 2n);
  }

  /** init_config + drill params when the chain has no config yet (needs the upgrade authority); returns the params */
  async ensureConfig() {
    const ch = this.chain;
    for (const k of [this.admin, ...Object.values(this.K)].filter(Boolean)) await this.topUp(k);
    let cfg = await ch.config();
    if (!cfg) {
      if (!this.admin) throw new Error('no config on this chain and no upgrade authority key in the run dir');
      const programData = PublicKey.findProgramAddressSync([this.program.toBuffer()], new PublicKey('BPFLoaderUpgradeab1e11111111111111111111111'))[0];
      await ch.send([ch.ix('init_config', { domain: await ch.genesisDomain() }, { admin: this.admin.publicKey, config: ch.configPda, witness_pool: ch.poolPda(1), fidelity: ch.poolPda(2), treasury: ch.poolPda(3), program_data: programData, system_program: SystemProgram.programId })], [this.admin]);
      cfg = await ch.config();
      await ch.send([ch.ix('set_params', { params: { ...cfg.params, ...DRILL_PARAMS } }, { admin: this.admin.publicKey, config: ch.configPda })], [this.admin]);
      cfg = await ch.config();
    }
    this.params = cfg.params;
    return cfg.params;
  }

  /** propose + activate a Grade B notary with its BatchLog; returns the BatchLog address */
  async addNotary(kp) {
    const ch = this.chain;
    const log = Keypair.generate();
    const rent = await this.conn.getMinimumBalanceForRentExemption(this.logSpace);
    await ch.send([
      SystemProgram.createAccount({ fromPubkey: this.admin.publicKey, newAccountPubkey: log.publicKey, lamports: rent, space: this.logSpace, programId: this.program }),
      ch.ix('propose_notary', { key: kp.publicKey, grade: 0, measurement: new Uint8Array(32), quote_hash: new Uint8Array(32), ops_payer: this.K.ops.publicKey },
        { admin: this.admin.publicKey, config: ch.configPda, notary: ch.notaryPda(kp.publicKey), batch_log: log.publicKey, measurement: null, system_program: SystemProgram.programId }),
    ], [this.admin, log]);
    // the batcher activates it when the notice runs out (permissionless)
    const n = await ch.notary(kp.publicKey);
    await this.waitSlot(BigInt(n.activate_after_slot));
    const b = new Batcher({ chain: ch, store: this.store, notary: kp.publicKey.toBase58(), payer: this.K.ops });
    await b.step();
    if ((await ch.notary(kp.publicKey)).status !== 1) throw new Error(`the batcher did not activate the notary: ${JSON.stringify(b.status)}`);
    return log.publicKey;
  }

  /** a tab the user opens and the notary settles (signed settle message, Ed25519 precompile): the notary's bond fills */
  async bond(kp, calls = 1000) {
    const ch = this.chain;
    const id = BigInt('0x' + randomBytes(6).toString('hex'));
    const tab = ch.tabPda(this.K.user.publicKey, id);
    await ch.send([ch.ix('open_tab', { id, deposit: BigInt(LAMPORTS_PER_SOL), session_key_hash: new Uint8Array(32), daily_cap: BigInt(LAMPORTS_PER_SOL), min_grade: 0 },
      { owner: this.K.user.publicKey, config: ch.configPda, tab, system_program: SystemProgram.programId })], [this.K.user]);
    const t = await ch.decoded('Tab', tab);
    const fee = BigInt((await ch.config()).params.fee_per_call);
    const domain = await ch.domain();
    // FZ-17: a notary holds at most 500 calls' worth unspent on a tab: reserve and settle in steps of 500 calls
    for (let done = 0; done < calls;) {
      done = Math.min(calls, done + 500);
      const meter = randomBytes(32);
      const rmsg = reserveMsg({ programId: this.program.toBytes(), domain, tab: tab.toBytes(), generation: BigInt(t.opened_slot), reserved: BigInt(done) * fee });
      await ch.send(ch.reserveIxs({ notary: kp.publicKey, tab, reserved: BigInt(done) * fee, msg: rmsg, sig: this.simKey(kp).sign(rmsg) }), [this.K.ops]);
      const msg = settleMsg({ programId: this.program.toBytes(), domain, tab: tab.toBytes(), generation: BigInt(t.opened_slot), paid: BigInt(done), exempt: 0n, tokensIn: BigInt(done * 100), tokensOut: BigInt(done * 40), meterRoot: meter });
      await ch.send([Chain.ed25519(kp.publicKey.toBytes(), msg, this.simKey(kp).sign(msg)), ch.ix('settle', { paid_calls: BigInt(done), exempt_calls: 0n, tokens_in: BigInt(done * 100), tokens_out: BigInt(done * 40), meter_root: meter },
        { config: ch.configPda, notary: ch.notaryPda(kp.publicKey), tab, witness_pool: ch.poolPda(1), fidelity: ch.poolPda(2), treasury: ch.poolPda(3), instructions: new PublicKey('Sysvar1nstructions1111111111111111111111111') })], [this.K.ops]);
    }
    const n = await ch.notary(kp.publicKey);
    return { bond: n.bond, ops_earned: n.ops_earned };
  }

  /** a fresh bonded notary for one drill */
  async freshNotary() {
    const kp = Keypair.generate();
    const batchLog = await this.addNotary(kp);
    await this.bond(kp);
    return { kp, batchLog, sim: new SimNotary({ store: this.store, programId: this.program.toBytes(), domain: await this.chain.domain(), key: this.simKey(kp) }) };
  }

  /** the FaultProven event of a transaction */
  async faultOf(sig) {
    const tx = await this.chain.tx(sig);
    const ev = this.chain.events(tx?.meta?.logMessages).find(e => e.name === 'FaultProven');
    return ev ? { kind: ['', 'omission', 'late', 'equivocation'][ev.data.kind], notary: ev.data.notary, seq: ev.data.seq.toString(), bounty_lamports: ev.data.bounty.toString(), forfeited_lamports: ev.data.forfeited?.toString(), bounty_to: ev.data.recipient, prover: ev.data.prover, slot: tx.slot } : null;
  }

  async omission() {
    const { kp, sim } = await this.freshNotary();
    const slot = BigInt(await this.chain.slot());
    const w = await sim.writeBatch(0n, 6, { afterSlot: slot - 12n, mutate: (i, r) => (i === 2 ? { ...r, usage_out: r.usage_out + 1 } : null) });
    const posted = await this.postAll(new Batcher({ chain: this.chain, store: this.store, notary: kp.publicKey.toBase58(), payer: this.K.ops }), 1);
    const p = w.promised[2];
    const promise = { receipt: p.bytes, issueSlot: p.issueSlot, sig: p.sig };
    const a = await assess({ chain: this.chain, store: this.store, promise });
    if (a.kind !== 'omission') throw new Error(`omission drill: assessed ${a.kind}: ${a.detail}`);
    const sig = await prove({ chain: this.chain, promise, a, prover: this.K.prover });
    return { drill: 'omission', forged: `batch 0 posted (${posted[0]?.sig}) with another leaf at the promised index 2: usage_out +1 after the promise was signed`, promised_leaf: hex(p.leaf), posted_leaf: hex(a.other), prove: 'prove_omission', sig, ...(await this.faultOf(sig)) };
  }

  async equivocation(witness) {
    const { kp, batchLog, sim } = await this.freshNotary();
    const slot = BigInt(await this.chain.slot());
    const w = await sim.writeBatch(0n, 4, { afterSlot: slot - 12n });
    const other = sim.signHead({ ...w.head, root: randomBytes(32) });
    const postSig = await this.chain.send(this.chain.postBatchIxs({ payer: this.K.ops.publicKey, notary: kp.publicKey.toBase58(), head: other, headMessage: headMsg(this.program.toBytes(), await this.chain.domain(), kp.publicKey.toBytes(), other), batchLog }), [this.K.ops]);
    await this.cosignOpen(await this.chain.slot());
    const r = await witness.step();
    const proven = r.proven.find(x => x.notary === kp.publicKey.toBase58());
    if (!proven) throw new Error(`equivocation drill: the witness did not prove it (${JSON.stringify(r)})`);
    return { drill: 'equivocation', forged: `the published head.json signs root ${hex(w.head.root).slice(0, 16)}…, the chain got root ${hex(other.root).slice(0, 16)}… for the same seq (${postSig})`, prove: 'prove_equivocation (one head against the chain), sent by a witness', sig: proven.sig, ...(await this.faultOf(proven.sig)) };
  }

  async late() {
    const { kp, sim } = await this.freshNotary();
    const slot = BigInt(await this.chain.slot());
    const w = await sim.writeBatch(0n, 3, { afterSlot: slot - 1n, writeHead: false });
    const p = w.promised[1];
    const promise = { receipt: p.bytes, issueSlot: p.issueSlot, sig: p.sig };
    const n = await this.chain.notary(kp.publicKey);
    await this.waitSlot(p.issueSlot + BigInt(n.max_merge_slots) + 1n);
    const a = await assess({ chain: this.chain, store: this.store, promise });
    if (a.kind !== 'late') throw new Error(`late drill: assessed ${a.kind}: ${a.detail}`);
    const sig = await prove({ chain: this.chain, promise, a, prover: this.K.prover });
    return { drill: 'late', forged: `promises for batch 0 issued at slot ${p.issueSlot}, the batch never posted (due by ${p.issueSlot + BigInt(n.max_merge_slots)})`, prove: 'prove_late', sig, ...(await this.faultOf(sig)) };
  }
}
export { sleep };
