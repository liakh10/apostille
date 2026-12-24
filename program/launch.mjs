/* Launch day for Post-Quantum Apostille, run with the dev wallet (the program's upgrade authority, the config's admin and dev, the creator of the root
   coin). In one run, every step skipped when already done (a second run finishes a half-done launch and changes nothing on a finished
   one):
     0. crons parked in vercel.crons.json (if any) go back into vercel.json, pushed, before anything else
     1. the service keys in ~/.config/apostille/ (made here when missing, chmod 600, never printed): notary.json (the Grade B notary's
        server key; the gateway signs with it: APOSTILLE_NOTARY_KEY), ops.json (the batcher's payer = the notary's ops payer),
        witness.json and witness-2.json (our two genesis witnesses)
        and notary-pq.pem (the SLH-DSA key of the second signature: APOSTILLE_PQ_KEY); needs Node 24.8+ or OpenSSL 3.5+ on this Mac
     2. `apostille` deployed through sol-ops when missing, then init_config (the launch parameters are in the program: CONTRACT §2)
     3. the coin's address first: the owner's own CA (in config.js `CA`, or --ca) or a mint key ending in "pump" (made into --mint-key);
        CA and PROGRAM into config.js, pushed, the live site checked until it shows the CA
     4. the root coin on pump.fun: with the owner's own CA the script waits for HIS create from this wallet (and checks its creator);
        otherwise a plain create_v2 from this wallet, 100% of creator fees to it, no fee sharing, no buy unless --buy
     5. set_root_mint: a tab owner holding 1,000,000 $PQA calls free within the daily quota
     6. our two genesis witnesses: each key gets its 0.1 SOL bond + rent from the dev, registers itself (owner = the dev), and is named
        genesis (a grade A quorum needs one while genesis_required)
     7. the Grade B notary proposed with its BatchLog (~0.68 SOL rent): it activates notary_delay (9,000 slots) later by the permissionless
        activate_notary, which the batcher (or this script run again) sends; Grade A comes later through propose_measurement + vouches
     8. the ops payer's float topped up to --ops-float SOL (default 0.2: batch posting and settle fees; refilled by draw_ops from the
        notary's ops earnings)
   Nothing optional is spent: no dev buy, nothing into any pool.

     node program/launch.mjs --keypair ~/keys/apostille-dev.json [--mint-key ~/keys/apostille-mint.json] [--ca <CA>] [--buy 0]
     node program/launch.mjs --dry --as <dev pubkey>        what it would do, nothing sent
     --url http://127.0.0.1:<port> [--config <file>] [--host http://127.0.0.1:<port>] [--keys-dir <dir>] is a rehearsal on a local
     clone: nothing pushed, Vercel untouched. */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn, spawnSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { web3, here, SITE, flag, has, home, sleep, t, sol, guard, pickUrl, isLocal, connOf, loadKey, pubOf, makeAp, makeSender, solOps, authorityOf, bs58 } from './ops.mjs';
guard();
const require = createRequire(import.meta.url);
const P = require('@pump-fun/pump-sdk');
const BN = require('bn.js');
const { Keypair, PublicKey, SystemProgram, LAMPORTS_PER_SOL } = web3;

const DRY = has('dry');
const url = await pickUrl();
const conn = connOf(url);
const LOCAL = isLocal(url);
const NO_PUSH = LOCAL || has('no-push');
const cfgFile = path.resolve(home(flag('config', path.join(SITE, 'config.js'))));
const coinFile = path.join(path.dirname(cfgFile), 'coin.json');
const KEYS = home(flag('keys-dir', '~/.config/apostille'));
const readCfg = () => fs.readFileSync(cfgFile, 'utf8');
// config.js holds `const CA = "…";` lines (or `CA: "…"` object fields): both forms read and written in place
const fieldRe = k => new RegExp(`(\\b${k}\\s*[:=]\\s*")([^"]*)(")`);
const field = k => (fieldRe(k).exec(readCfg()) || [])[2] || '';
const setField = (k, v) => { const b = readCfg(); if (!fieldRe(k).test(b)) { console.log(`  config.js has no ${k} field: not written`); return false; } const a = b.replace(fieldRe(k), `$1${v}$3`); if (a !== b) fs.writeFileSync(cfgFile, a); return a !== b; };
const NAME = field('NAME') || 'Post-Quantum Apostille', TICKER = field('TICKER') || 'PQA';
const SITE_URL = `https://${(field('DOMAIN') || 'apostille-sol.vercel.app').replace(/^https?:\/\//, '')}`;
const BUY = Math.round(Number(flag('buy', '0')) * LAMPORTS_PER_SOL);
const sdk = new P.PumpSdk();
const curveOf = m => P.bondingCurvePda(new PublicKey(m));

let signer = null, dev;
const devFile = home(flag('keypair', '~/keys/apostille-dev.json'));
if (DRY) dev = new PublicKey(flag('as'));
else { try { signer = loadKey(devFile); } catch { console.log('\n  could not read the dev key file (pass --keypair)\n'); process.exit(1); } dev = signer.publicKey; }

/* 0 */
if (!LOCAL) {
  const { restoreCrons } = await import(new URL('../../_solkit/ops/keeper-cron.mjs', import.meta.url));
  await restoreCrons(new URL('..', import.meta.url));
}

const ap = makeAp(conn, dev);
const { K, PID, m } = ap;
const start = DRY ? 0 : await conn.getBalance(dev, 'confirmed');
console.log(`\n  ${NAME} · program ${PID.toBase58()}\n  dev ${dev.toBase58()} (${sol(start)} SOL)${DRY ? ' (simulation)' : ''}${LOCAL ? ' · local rehearsal' : ''}`);
const spentSoFar = async () => (DRY ? '' : ` · dev spent ${sol(start - (await conn.getBalance(dev, 'confirmed')))} SOL so far`);
const sendRaw = makeSender(conn, dev, { local: LOCAL, dry: DRY, signer, spent: spentSoFar });
const send = async (...a) => { try { return await sendRaw(...a); } catch (e) { console.log('  ' + e.message); process.exit(1); } };
const git = (...a) => spawnSync('git', ['-C', SITE, ...a], { encoding: 'utf8' });
function push(files, message) {
  if (NO_PUSH || cfgFile !== path.join(SITE, 'config.js')) { console.log(`  (not pushed: ${LOCAL ? 'local rehearsal' : '--no-push or a scratch config'})`); return; }
  git('add', '--', ...files);
  const dirty = git('diff', '--cached', '--name-only', '--', ...files).stdout.trim();
  const c = dirty ? git('commit', '-m', message, '--', ...files) : git('commit', '--allow-empty', '-m', message);
  const p = git('push', 'origin', 'HEAD');
  console.log(c.status === 0 && p.status === 0 ? `  pushed: ${message}` : `  git: ${(c.stderr + p.stderr).trim().slice(0, 200)}`);
}

/* 1. the service keys (public keys only are printed) */
const keyFile = n => path.join(KEYS, `${n}.json`);
function ensureKey(n) {
  const f = keyFile(n);
  if (!fs.existsSync(f)) {
    if (DRY) return null;
    fs.mkdirSync(KEYS, { recursive: true, mode: 0o700 });
    const r = spawnSync('solana-keygen', ['new', '--no-bip39-passphrase', '-s', '-o', f], { encoding: 'utf8' });
    if (r.status !== 0) { console.log(`  could not make ${f}`); process.exit(1); }
    fs.chmodSync(f, 0o600);
    console.log(`  made ${f} (${pubOf(f).toBase58()})`);
  }
  return pubOf(f);
}
const NOTARY = flag('notary', '') ? new PublicKey(flag('notary')) : ensureKey('notary');
const OPS_PAYER = ensureKey('ops');
// the second signature on every receipt: an SLH-DSA key as PEM, for APOSTILLE_PQ_KEY on the gateway; its public half is what
// verifiers pin (config.js PQ_KEY). It is made once and never replaced here: a new key would orphan every receipt before it.
const pqFile = path.join(KEYS, 'notary-pq.pem');
let PQ_PUB = null;
if (fs.existsSync(pqFile) || !DRY) {
  const { pqGenerate, pqSigner } = await import(new URL('../gateway/src/pq.mjs', import.meta.url));
  if (!fs.existsSync(pqFile)) { fs.writeFileSync(pqFile, await pqGenerate(), { mode: 0o600, flag: 'wx' }); console.log(`  made ${pqFile}`); }
  PQ_PUB = (await pqSigner(fs.readFileSync(pqFile, 'utf8'))).pub.toString('hex');
}
const WITNESSES = ['witness', 'witness-2'].map(n => ({ name: n, pub: ensureKey(n) }));
console.log(`  post-quantum key ${PQ_PUB || '(made on the real run)'}`);
console.log(`  notary ${NOTARY ? NOTARY.toBase58() : '(made on the real run)'} · ops payer ${OPS_PAYER ? OPS_PAYER.toBase58() : '(made on the real run)'}`);

/* 2. the program and init_config */
{
  let auth = await authorityOf(conn, PID);
  if (auth === 'closed') { console.log('  this program id was closed for good: it cannot be deployed again (a new program id is needed)\n'); process.exit(1); }
  if (auth === undefined) {
    const so = fs.statSync(path.join(here, 'target/deploy/apostille.so')).size;
    const rent = await conn.getMinimumBalanceForRentExemption(so + 45) + await conn.getMinimumBalanceForRentExemption(36);
    if (DRY) console.log(`  apostille: would be deployed by sol-ops (${(so / 1024).toFixed(0)} KB, ${sol(rent)} SOL rent)`);
    else {
      console.log(`  ${t()}  sol-ops deploy apostille (${(so / 1024).toFixed(0)} KB, ${sol(rent)} SOL rent)…`);
      const r = solOps('deploy', devFile, url);
      console.log(r.tail);
      auth = await authorityOf(conn, PID);
      if (r.status !== 0 || auth === undefined) { console.log('  the deploy did not finish: run the same command again (it resumes)\n'); process.exit(1); }
      const pd = await conn.getAccountInfo(new PublicKey((await conn.getAccountInfo(PID)).data.subarray(4, 36)));
      const at = Number(Buffer.from(pd.data).readBigUInt64LE(4));
      for (let i = 0; i < 60 && (await conn.getSlot('confirmed')) <= at + 1; i++) await sleep(500);
      console.log(`  apostille deployed${await spentSoFar()}`);
    }
  }
  if (auth !== undefined && (!auth || !auth.equals(dev))) { console.log(`  this wallet is not the program's upgrade authority (${auth ? auth.toBase58() : 'none'}): stopped\n`); process.exit(1); }
}
const readConfig = () => ap.fetch('config', K.config);
let c = await readConfig();
if (!c) {
  if (DRY) console.log('  init_config would run (admin = dev = this wallet, the launch parameters)');
  else {
    await send([await m.initConfig([...bs58.decode(await conn.getGenesisHash())]).accountsPartial({ admin: dev, config: K.config, witnessPool: K.pool(1), fidelity: K.pool(2), treasury: K.pool(3), programData: K.programData }).instruction()], 'init_config: admin and dev = this wallet, the launch parameters, domain = this cluster\'s genesis hash', { units: 200_000 });
    c = await readConfig();
  }
}
if (c) {
  if (!c.admin.equals(dev)) { console.log(`  the admin is ${c.admin.toBase58()}, not this wallet: stopped\n`); process.exit(1); }
  if (!Buffer.from(c.domain).equals(Buffer.from(bs58.decode(await conn.getGenesisHash())))) { console.log('  the config\'s domain is not this cluster\'s genesis hash: stopped\n'); process.exit(1); }
  console.log(`  config: fee ${sol(c.params.feePerCall)} SOL per call, split ${c.params.opsBps}/${c.params.witnessBps}/${c.params.fidelityBps}/${c.params.treasuryBps}, epochs of ${c.params.epochBatches} batches, genesis rule ${c.genesisRequired ? 'on' : 'off'}`);
}

/* 3. the CA first */
const rootSet = c && !c.rootMint.equals(PublicKey.default);
const mintFile = home(flag('mint-key', LOCAL ? path.join(here, 'test/.run/root-mint.json') : '~/keys/apostille-mint.json'));
let mintKp = null, MINT;
const ownCa = flag('ca', !fs.existsSync(mintFile) && /^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(field('CA')) ? field('CA') : '');
if (rootSet) MINT = c.rootMint;
else if (ownCa) MINT = new PublicKey(ownCa);
else if (DRY && !fs.existsSync(mintFile)) MINT = Keypair.generate().publicKey;
else {
  if (!fs.existsSync(mintFile)) {
    const secs = Number(flag('grind-secs', LOCAL ? '20' : '300'));
    console.log(`  ${t()}  making the coin's address: a key ending in "pump" (up to ${Math.round(secs / 60) || 1} min, a plain key after that)…`);
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ap-grind-'));
    const made = await new Promise(res => {
      const g = spawn('solana-keygen', ['grind', '--ends-with', 'pump:1'], { cwd: dir, stdio: 'ignore' });
      const stop = setTimeout(() => g.kill('SIGKILL'), secs * 1000);
      g.on('exit', () => { clearTimeout(stop); res(fs.readdirSync(dir).find(f => f.endsWith('pump.json')) || null); });
    });
    fs.mkdirSync(path.dirname(mintFile), { recursive: true });
    if (made) { fs.copyFileSync(path.join(dir, made), mintFile); fs.unlinkSync(path.join(dir, made)); }
    else fs.writeFileSync(mintFile, JSON.stringify(Array.from(Keypair.generate().secretKey)));
    fs.chmodSync(mintFile, 0o600);
    for (const f of fs.readdirSync(dir)) fs.unlinkSync(path.join(dir, f));
    fs.rmdirSync(dir);
    console.log(made ? '  a "pump" address found' : '  no "pump" address in time: a plain address instead');
  }
  mintKp = loadKey(mintFile);
  MINT = mintKp.publicKey;
}
console.log(`  $${TICKER} ${MINT.toBase58()}`);
if (ownCa && !DRY && !rootSet && !(await conn.getAccountInfo(curveOf(MINT)).catch(() => null))) console.log(`  ${t()}  waiting for ${MINT.toBase58()} to be created on pump.fun from ${dev.toBase58()}…: create it NOW (a plain create: name ${NAME}, ticker ${TICKER}, no fee sharing)`);
const xUrl = field('X'), domain = field('DOMAIN');
const statusOf = u => fetch(u, { cache: 'no-store', redirect: 'follow' }).then(r => r.status).catch(() => 0);
const HOST = LOCAL && flag('host', '') ? flag('host', '') : domain ? `https://${domain.replace(/^https?:\/\//, '')}` : SITE_URL;
if (DRY) {
  const [a, b] = await Promise.all([statusOf(`${HOST}/config.js?t=${Date.now()}`), statusOf(`${HOST}/coin.png`)]);
  console.log(`  site: ${HOST}/config.js: ${a}; coin.png: ${b}${b === 200 || ownCa ? '' : ' (a create by this script would be REFUSED until it is 200)'}`);
} else {
  const meta = { name: NAME, symbol: TICKER, description: 'Change one setting, and every AI call comes back with a receipt the chain can check.', image: `${HOST}/coin.png`, showName: true, createdOn: 'https://pump.fun', ...(xUrl ? { twitter: xUrl } : {}), website: HOST };
  const before = fs.existsSync(coinFile) ? fs.readFileSync(coinFile, 'utf8') : '';
  const next = JSON.stringify(meta, null, 1) + '\n';
  if (before !== next) fs.writeFileSync(coinFile, next);
  const changed = [setField('CA', MINT.toBase58()), setField('PROGRAM', PID.toBase58()), ...(PQ_PUB ? [setField('PQ_KEY', PQ_PUB)] : [])].some(Boolean);
  if (changed || before !== next) { console.log('  config.js: CA, PROGRAM written · coin.json written'); push(['config.js', 'coin.json'], `CA ${MINT.toBase58()}`); }
  else console.log('  config.js: CA already there');
  if (!NO_PUSH) {
    process.stdout.write(`  ${t()}  waiting for the live site to show the CA (${HOST}/config.js)`);
    let live = false;
    for (let i = 0; i < 90 && !live; i++) {
      const r1 = await fetch(`${HOST}/config.js?t=${Date.now()}`, { cache: 'no-store' }).catch(() => null);
      if (r1 && r1.ok && (await r1.text()).includes(MINT.toBase58())) { live = true; process.stdout.write(' · live\n'); break; }
      process.stdout.write('.'); await sleep(4000);
    }
    if (!live) { console.log(`\n  STOPPED: after 6 minutes the live site still does not show the CA. Nothing was created; check the deploy, then run the same command again.\n`); process.exit(1); }
  }
}

/* 4. the root coin */
if (!(await conn.getAccountInfo(curveOf(MINT)))) {
  if (DRY) console.log(`  $${TICKER}: ${ownCa ? 'the owner creates it on pump.fun from this wallet' : `would be created by ${dev.toBase58().slice(0, 6)}…`}, creator fees 100% to it`);
  else if (!mintKp) {
    console.log(`  ${t()}  waiting for ${MINT.toBase58()} to be created on pump.fun from ${dev.toBase58()}… (a plain create: name ${NAME}, ticker ${TICKER}, no fee sharing)`);
    while (!(await conn.getAccountInfo(curveOf(MINT)).catch(() => null))) await sleep(4000);
    console.log(`  ${t()}  $${TICKER} is on pump.fun`);
  } else {
    const img = `${HOST}/coin.png`;
    const st = await statusOf(img);
    if (st !== 200) { console.log(`  STOPPED before the create: the coin's image ${img} answers ${st}, and pump.fun keeps the metadata for good. Publish it, then run the same command again.\n`); process.exit(1); }
    const uri = `${HOST}/coin.json`;
    let ixs;
    if (BUY > 0) {
      const global = await new P.OnlinePumpSdk(conn).fetchGlobal();
      const amount = P.getBuyTokenAmountFromSolAmount({ global, feeConfig: null, mintSupply: null, bondingCurve: null, amount: new BN(BUY) });
      ixs = await sdk.createV2AndBuyInstructions({ global, mint: MINT, name: NAME, symbol: TICKER, uri, creator: dev, user: dev, amount, solAmount: new BN(Math.floor(BUY * 1.05)), mayhemMode: false });
    } else ixs = [await sdk.createV2Instruction({ mint: MINT, name: NAME, symbol: TICKER, uri, creator: dev, user: dev, mayhemMode: false })];
    ixs.splice(1, 0, SystemProgram.transfer({ fromPubkey: dev, toPubkey: MINT, lamports: 20_000 }));
    await send(ixs, `$${TICKER} created on pump.fun, creator fees 100% to the dev${BUY ? `, first buy ${BUY / LAMPORTS_PER_SOL} SOL` : ''}`, { extra: [mintKp], units: 400_000 });
  }
}
const curve = await conn.getAccountInfo(curveOf(MINT));
if (curve) {
  const creator = new PublicKey(curve.data.subarray(49, 81));
  if (!creator.equals(dev)) { console.log(`  $${TICKER}'s creator is ${creator.toBase58()}, not this wallet: stopped\n`); process.exit(1); }
  console.log(`  $${TICKER}: creator fees 100% to the dev, no sharing config`);
}

/* 5. the holder exemption */
c = DRY ? c : await readConfig();
if (c && c.rootMint.equals(PublicKey.default) && !DRY) await send([await m.setRootMint().accountsPartial({ admin: dev, config: K.config, mint: MINT }).instruction()], `set_root_mint: 1,000,000 $${TICKER} on a tab owner's account = free calls within the daily quota`, { units: 60_000 });
else if (c && !DRY) console.log(`  set_root_mint: $${TICKER} already set`);

/* 6. the genesis witnesses */
for (const wv of WITNESSES) {
  if (!wv.pub || !c) { console.log(`  witness ${wv.name}: would register with a 0.1 SOL bond and be named genesis`); continue; }
  let W = await ap.fetch('witness', K.witness(wv.pub));
  if (!W) {
    const bond = BigInt(c.params.witnessBond.toString());
    const need = bond + BigInt(await conn.getMinimumBalanceForRentExemption(8 + 128)) + 1_000_000n;
    const have = BigInt(await conn.getBalance(wv.pub, 'confirmed'));
    if (DRY) { console.log(`  witness ${wv.name}: would get ${sol(need)} SOL and register (bond ${sol(bond)})`); continue; }
    if (have < need) await send([SystemProgram.transfer({ fromPubkey: dev, toPubkey: wv.pub, lamports: need - have })], `witness ${wv.name}: ${sol(need - have)} SOL for its bond and rent`, { units: 1000 });
    const wk = loadKey(keyFile(wv.name));
    await makeSender(conn, wk.publicKey, { local: LOCAL, signer: wk })([await m.registerWitness(dev, new BN(bond.toString())).accountsPartial({ key: wk.publicKey, ownerAccount: dev, config: K.config, witness: K.witness(wk.publicKey) }).instruction()], `witness ${wv.name} registered (bond ${sol(bond)} SOL, owner = the dev)`, { units: 60_000 });
    W = await ap.fetch('witness', K.witness(wv.pub));
  }
  if (W && !W.genesis && !DRY && c.genesisRequired) await send([await m.setGenesisWitness().accountsPartial({ admin: dev, config: K.config, witness: K.witness(wv.pub) }).instruction()], `witness ${wv.name}: genesis`, { units: 40_000 });
  else if (W && !DRY) console.log(`  witness ${wv.name}: registered${W.genesis ? ', genesis' : ''}`);
}

/* 7. the Grade B notary */
if (NOTARY && c) {
  let N = await ap.fetch('notary', K.notary(NOTARY));
  if (!N) {
    if (DRY) console.log('  notary: would be proposed (grade B) with its BatchLog (~0.68 SOL rent)');
    else {
      const log = Keypair.generate();
      await send([await ap.createBatchLogIx(dev, log.publicKey, 'launch'), await m.proposeNotary(NOTARY, 0, Array(32).fill(0), Array(32).fill(0), OPS_PAYER).accountsPartial({ admin: dev, config: K.config, notary: K.notary(NOTARY), batchLog: log.publicKey, measurement: null }).instruction()], `notary ${NOTARY.toBase58().slice(0, 8)}… proposed (grade B), BatchLog ${log.publicKey.toBase58()}`, { extra: [log], units: 200_000 });
      N = await ap.fetch('notary', K.notary(NOTARY));
    }
  }
  if (N && N.status === 0) {
    const now = await conn.getSlot('confirmed');
    if (now >= Number(N.activateAfterSlot) && !DRY) { await send([await m.activateNotary().accountsPartial({ config: K.config, notary: K.notary(NOTARY), measurement: null }).instruction()], 'notary activated', { units: 60_000 }); }
    else console.log(`  notary: proposed, active from slot ${N.activateAfterSlot} (now ${now}): the batcher sends activate_notary then (or run this again)`);
  } else if (N) console.log(`  notary: ${['proposed', 'active', 'retired', 'faulted'][N.status]}`);
}

/* 8. the ops payer's float */
if (OPS_PAYER) {
  const want = BigInt(Math.round(Number(flag('ops-float', '0.2')) * LAMPORTS_PER_SOL));
  const have = DRY ? 0n : BigInt(await conn.getBalance(OPS_PAYER, 'confirmed'));
  if (want > 0n && have < want) {
    if (DRY) console.log(`  ops float: would top ${OPS_PAYER.toBase58().slice(0, 8)}… up to ${sol(want)} SOL`);
    else await send([SystemProgram.transfer({ fromPubkey: dev, toPubkey: OPS_PAYER, lamports: want - have })], `ops float: ${sol(want - have)} SOL to ${OPS_PAYER.toBase58().slice(0, 8)}… (now ${sol(want)} SOL)`, { units: 1000 });
  } else if (!DRY) console.log(`  ops float: ${sol(have)} SOL, enough`);
}

if (!DRY) push(['config.js'], 'Post-Quantum Apostille is live on chain');
const done = DRY ? '' : ` · the launch cost the dev ${sol(start - (await conn.getBalance(dev, 'confirmed')))} SOL in all`;
console.log(`\n  done. ${NAME} is on chain${done}\n`);
process.exit(0);
