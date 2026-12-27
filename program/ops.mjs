/* What the suite, launch.mjs and wind-down.mjs share: the RPC (a Helius site key that answers, else publicnode; --url for a rehearsal),
   the dev key (a solana-cli JSON array or the base58 string Phantom exports), the `apostille` client from its IDL (PDAs, the BatchLog
   reader, Ed25519 instructions for signed heads / settles / promises), a sender that simulates first and resends until confirmed, and
   sol-ops for the program (deployed from a staging folder holding only its .so, keypair and IDL). */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
export const web3 = require('@solana/web3.js');
export const anchor = require('@coral-xyz/anchor');
const bs58m = require('bs58'), bs58 = bs58m.default || bs58m;
export { bs58 };
const { Connection, Keypair, PublicKey, TransactionMessage, VersionedTransaction, ComputeBudgetProgram, Ed25519Program, SystemProgram } = web3;

export const here = path.dirname(fileURLToPath(import.meta.url));
export const SITE = path.resolve(here, '..');
export const OPS = path.resolve(SITE, '..', '_solkit', 'ops');
export const argv = process.argv.slice(2);
export const flag = (n, d) => { const i = argv.indexOf('--' + n); return i < 0 ? d : argv[i + 1]; };
export const has = n => argv.includes('--' + n);
export const home = p => String(p).replace(/^~(?=$|\/)/, os.homedir());
export const sleep = ms => new Promise(r => setTimeout(r, ms));
export const t = () => new Date().toLocaleTimeString();
export const sol = l => (Number(l) / 1e9).toFixed(4);
export const hideKey = s => String(s).replace(/api-key=[\w-]+/g, 'api-key=…');
export function guard() {
  const scrub = e => hideKey((e && (e.stack || e.message)) || e);
  process.on('uncaughtException', e => { console.log('\n  stopped: ' + scrub(e) + '\n'); process.exit(1); });
  process.on('unhandledRejection', e => { console.log('\n  stopped: ' + scrub(e) + '\n'); process.exit(1); });
}

export async function pickUrl() {
  if (flag('url', '')) return flag('url', '');
  const keys = (() => { try { return fs.readFileSync(path.join(os.homedir(), '.config/helius/site_keys'), 'utf8').split(/\s+/).filter(Boolean); } catch { return []; } })();
  for (const k of [...keys].sort(() => Math.random() - 0.5)) {
    try { const r = await fetch(`https://mainnet.helius-rpc.com/?api-key=${k}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{"jsonrpc":"2.0","id":1,"method":"getSlot"}', signal: AbortSignal.timeout(8000) }); if (r.ok && !(await r.json()).error) return `https://mainnet.helius-rpc.com/?api-key=${k}`; } catch {}
  }
  return 'https://solana-rpc.publicnode.com';
}
export const isLocal = url => /^https?:\/\/(127\.0\.0\.1|localhost)(:|\/|$)/.test(url);
/* lists of accounts through _solkit/scan.js: the paged method, then the old name; whole, or an error */
const { makeScan } = await import('../../_solkit/scan.js');
export const connOf = url => {
  const conn = new Connection(url, 'confirmed');
  const rpc = async (method, params) => {
    for (let a = 0; ; a++) {
      const r = await fetch(url, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }), signal: AbortSignal.timeout(30_000) }).catch(e => ({ failed: e }));
      if (r.failed || r.status === 429 || r.status >= 500) { if (a < 5) { await sleep(600 * 2 ** a); continue; } throw Object.assign(Error(`${method}: the node did not answer${r.status ? ` (${r.status})` : ''}`), { code: r.status || -32603 }); }
      const j = await r.json().catch(() => ({ error: { code: r.status, message: `the node answered ${r.status}` } }));
      if (j.error) throw Object.assign(Error(`${method}: ${hideKey(j.error.message)}`), { code: j.error.code });
      return j.result;
    }
  };
  return makeScan({ rpc }).patchConnection(conn, { PublicKey });
};

export function loadKey(file) {
  const raw = fs.readFileSync(home(file), 'utf8').trim();
  return Keypair.fromSecretKey(raw.startsWith('[') ? Uint8Array.from(JSON.parse(raw)) : bs58.decode(raw));
}
/* the PUBLIC key of a key file (a JSON array), never its secret */
export function pubOf(file) {
  try { const a = JSON.parse(fs.readFileSync(home(file), 'utf8')); return new PublicKey(Uint8Array.from(a.slice(32, 64))); } catch { return null; }
}

const u64 = n => { const b = Buffer.alloc(8); b.writeBigUInt64LE(BigInt(n)); return b; };
export const POOL = { witness: 1, fidelity: 2, treasury: 3 };
export const RINGS = { launch: { ring: 1024, cring: 64 }, quick: { ring: 16, cring: 8 } };
export const batchLogSpace = (build = 'launch') => 8 + 64 + RINGS[build].ring * 96 + RINGS[build].cring * 120;

/* the `apostille` client: PDAs, the BatchLog reader and instruction builders from the committed IDL (this wallet object never signs) */
export function makeAp(conn, payer, idlFile = path.join(here, 'idl', 'apostille.json')) {
  const idl = JSON.parse(fs.readFileSync(idlFile, 'utf8'));
  const wallet = { publicKey: payer, signTransaction: async x => x, signAllTransactions: async x => x };
  const program = new anchor.Program(idl, new anchor.AnchorProvider(conn, wallet, { commitment: 'confirmed' }));
  const PID = program.programId;
  const pda = (...s) => PublicKey.findProgramAddressSync(s, PID)[0];
  const pk = x => new PublicKey(x).toBuffer();
  const K = {
    config: pda(Buffer.from('config')),
    pool: kind => pda(Buffer.from('pool'), Buffer.from([kind])),
    notary: key => pda(Buffer.from('notary'), pk(key)),
    measurement: digest => pda(Buffer.from('measurement'), Buffer.from(digest)),
    epoch: (key, n) => pda(Buffer.from('epoch'), pk(key), u64(n)),
    witness: key => pda(Buffer.from('witness'), pk(key)),
    tab: (owner, id) => pda(Buffer.from('tab'), pk(owner), u64(id)),
    holder: owner => pda(Buffer.from('holder'), pk(owner)),
    programData: PublicKey.findProgramAddressSync([PID.toBuffer()], new PublicKey('BPFLoaderUpgradeab1e11111111111111111111111'))[0],
    instructions: web3.SYSVAR_INSTRUCTIONS_PUBKEY,
  };
  const fetch = async (kind, addr) => { try { return await program.account[kind].fetch(addr, 'confirmed'); } catch { return null; } };
  /* BatchLog entries by hand (CONTRACT §1) */
  async function batchLog(addr) {
    const info = await conn.getAccountInfo(new PublicKey(addr), 'confirmed');
    if (!info) return null;
    const d = info.data, ring = d.readUInt32LE(40), cring = d.readUInt32LE(44);
    const entry = seq => { const at = 72 + (Number(seq) % ring) * 96; return { seq: d.readBigUInt64LE(at), root: d.subarray(at + 8, at + 40), size: d.readUInt32LE(at + 40), cosigns: d[at + 44], posted: d[at + 45] === 1, postedSlot: d.readBigUInt64LE(at + 48), signersHash: d.subarray(at + 56, at + 88), bondSum: d.readBigUInt64LE(at + 88) }; };
    const cosign = seq => { const at = 72 + ring * 96 + (Number(seq) % cring) * 120; const n = d[at + 72]; return { seq: d.readBigUInt64LE(at), signers: [...Array(n).keys()].map(i => d.readUInt32LE(at + 8 + 4 * i)), n, earned: d[at + 73], budget: d.readBigUInt64LE(at + 80), seed: d.subarray(at + 88, at + 120) }; };
    const find = seq => { const e = entry(seq); return e.posted && e.seq === BigInt(seq) ? e : null; };
    return { notary: new PublicKey(d.subarray(8, 40)), ring, cring, entry, cosign, find, size: d.length };
  }
  /* an Ed25519 precompile instruction in the one layout the program accepts (key 16, sig 48, msg 112, indexes 0xFFFF) */
  const ed25519 = (kp, msg) => Ed25519Program.createInstructionWithPrivateKey({ privateKey: kp.secretKey, message: Buffer.from(msg) });
  const ed25519Sig = (pub, sig, msg) => Ed25519Program.createInstructionWithPublicKey({ publicKey: new PublicKey(pub).toBuffer(), signature: Buffer.from(sig), message: Buffer.from(msg) });
  /* the BatchLog account: made by the client (owner = this program), bound by propose_notary in the same transaction */
  async function createBatchLogIx(payerKey, logKey, build = 'launch') {
    const space = batchLogSpace(build);
    return SystemProgram.createAccount({ fromPubkey: payerKey, newAccountPubkey: logKey, lamports: await conn.getMinimumBalanceForRentExemption(space), space, programId: PID });
  }
  /* AP-16: the cosign sample seed of a batch: kept in its cosign entry from the first cosign, else read from the SlotHashes sysvar
     (the hash of the oldest slot >= posted_slot + cosign_delay); null while that slot is not in the sysvar yet */
  async function sampleSeed(logAddr, seq, cosignDelay) {
    const L = await batchLog(logAddr), e = L && L.find(seq);
    if (!e) return null;
    const c = L.cosign(seq);
    if (c.seq === BigInt(seq) && c.seed.some(x => x)) return Buffer.from(c.seed);
    const sh = (await conn.getAccountInfo(web3.SYSVAR_SLOT_HASHES_PUBKEY, 'confirmed')).data;
    const n = Number(sh.readBigUInt64LE(0)), target = e.postedSlot + BigInt(cosignDelay);
    let found = null;
    for (let i = 0; i < n; i++) { const s = sh.readBigUInt64LE(8 + 40 * i); if (s < target) return found; found = Buffer.from(sh.subarray(16 + 40 * i, 48 + 40 * i)); if (s === target) return found; }
    return null;
  }
  /* verify's return data (Borsh VerifyResult) from a simulation or a transaction's meta */
  const decodeVerify = b64 => program.coder.types.decode('verifyResult', Buffer.from(b64, 'base64'));
  return { program, idl, PID, K, fetch, batchLog, sampleSeed, ed25519, ed25519Sig, createBatchLogIx, decodeVerify, m: program.methods };
}

/* send: simulated first (a refusal stops with the program's logs), resent until confirmed, re-signed when its blockhash expires */
export function makeSender(conn, payer, { local = false, dry = false, signer = null, quiet = false, spent = null } = {}) {
  return async function send(ixs, label, { extra = [], units = 400_000 } = {}) {
    const { blockhash, lastValidBlockHeight } = await conn.getLatestBlockhash('confirmed');
    const tx = new VersionedTransaction(new TransactionMessage({ payerKey: payer, recentBlockhash: blockhash, instructions: [ComputeBudgetProgram.setComputeUnitLimit({ units }), ComputeBudgetProgram.setComputeUnitPrice({ microLamports: local ? 0 : 200_000 }), ...ixs] }).compileToV0Message());
    if (!dry) tx.sign([signer, ...extra]);
    const sim = await conn.simulateTransaction(tx, { sigVerify: false, replaceRecentBlockhash: dry });
    if (sim.value.err) { const e = Error(`${label} REFUSED ${JSON.stringify(sim.value.err)}\n    ${(sim.value.logs || []).slice(-8).join('\n    ')}`); e.refused = true; e.logs = sim.value.logs || []; throw e; }
    if (dry) { if (!quiet) console.log(`  ${label}: simulation ok (${sim.value.unitsConsumed} CU)`); return null; }
    const raw = tx.serialize();
    const sig = await conn.sendRawTransaction(raw, { skipPreflight: true, maxRetries: 5 });
    for (let i = 0; ; i++) {
      await sleep(local ? 300 : 1500);
      const st = (await conn.getSignatureStatuses([sig])).value[0];
      if (st && st.confirmationStatus && st.confirmationStatus !== 'processed') { if (st.err) throw Error(`${label} FAILED ${JSON.stringify(st.err)}`); break; }
      if ((await conn.getBlockHeight('confirmed')) > lastValidBlockHeight) { if (!quiet) console.log(`  ${label}: expired, sending it again`); return send(ixs, label, { extra, units }); }
      if (i % 2 === 1) await conn.sendRawTransaction(raw, { skipPreflight: true, maxRetries: 0 }).catch(() => {});
    }
    if (!quiet) console.log(`  ${t()}  ${label}  ${sig}${spent ? await spent() : ''}`);
    return sig;
  };
}

/* a staging folder for the program, shaped as sol-ops expects: <dir>/program/target/{deploy,idl} */
export function stage(name = 'apostille') {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), `ap-${name}-`));
  const dep = path.join(dir, 'program', 'target', 'deploy'), idl = path.join(dir, 'program', 'target', 'idl');
  fs.mkdirSync(dep, { recursive: true }); fs.mkdirSync(idl, { recursive: true });
  const src = path.join(here, 'target', 'deploy');
  if (!fs.existsSync(path.join(src, name + '.so'))) throw Error(`no target/deploy/${name}.so: build the program first (zsh test/build.sh)`);
  fs.copyFileSync(path.join(src, name + '.so'), path.join(dep, name + '.so'));
  const kp = fs.existsSync(path.join(src, name + '-keypair.json')) ? path.join(src, name + '-keypair.json') : path.join(os.homedir(), '.config', 'apostille', `${name}-program-keypair.json`);
  fs.copyFileSync(kp, path.join(dep, name + '-keypair.json'));
  fs.chmodSync(path.join(dep, name + '-keypair.json'), 0o600);
  fs.copyFileSync(path.join(here, 'idl', name + '.json'), path.join(idl, name + '.json'));
  return { dir, done() { fs.rmSync(dir, { recursive: true, force: true }); } };
}

/* sol-ops <cmd> for the program (deploy or close), the key file as given; returns its exit status and the tail of its output */
export function solOps(cmd, keyFile, url, extraArgs = [], name = 'apostille') {
  const s = stage(name);
  try {
    const r = spawnSync('node', ['sol-ops.mjs', cmd, '--project', s.dir, '--keypair', home(keyFile), '--url', url, '--yes', ...(isLocal(url) ? ['--fee', '0'] : []), ...extraArgs], { cwd: OPS, encoding: 'utf8', timeout: 3_600_000 });
    const out = hideKey((r.stdout || '') + (r.stderr || ''));
    return { status: r.status, tail: out.split('\n').filter(l => l.trim()).slice(-6).map(l => '    ' + l.trim()).join('\n') };
  } finally { s.done(); }
}

/* the program's upgrade authority: undefined = not deployed, 'closed' = closed for good, null = frozen */
export async function authorityOf(conn, id) {
  const p = await conn.getAccountInfo(id);
  if (!p) return undefined;
  const pd = await conn.getAccountInfo(new PublicKey(p.data.subarray(4, 36)));
  if (!pd || pd.data.length < 45) return 'closed';
  return pd.data[12] === 1 ? new PublicKey(pd.data.subarray(13, 45)) : null;
}
