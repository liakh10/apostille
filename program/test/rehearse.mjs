// Launch day and closing of Apostille, rehearsed on a fresh chain with pump.fun cloned and no program loaded, with the dev key as a
// BASE58 STRING file (the real key path): launch.mjs makes the service keys (in a scratch keys dir), deploys the LAUNCH build through
// sol-ops, runs init_config, writes the CA first (a scratch config.js served with a stand-in coin.png on a local port), creates the coin
// with all its creator fees to the dev, sets the root mint, registers our two genesis witnesses with their bonds, proposes the grade B
// notary with its BatchLog and tops up the ops float; a second run finds everything done and spends nothing; --dry simulates. Then a
// first day: a holder buys 1,000,000+ $APOSTILLE on the curve (a Token-2022 account), opens a tab and its exemption is refreshed from
// that account. wind-down.mjs then closes everything in one run from that live state: the tab's deposit to its owner, the witnesses'
// bonds to the dev, the BatchLog's rent back, our keys swept to the dev, the program closed; a second run has nothing to do.
// AP_OWN_CA=1: the owner brings his own CA (in config.js): launch.mjs waits for his create from the dev wallet.
// Run: zsh test/rehearse.sh (or test/own-ca.sh)
import fs from 'node:fs';
import path from 'node:path';
import http from 'node:http';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';
import { web3, makeAp, makeSender, authorityOf, batchLogSpace } from '../ops.mjs';
const require = createRequire(import.meta.url);
const bs58 = (m => m.default || m)(require('bs58'));
const P = require('@pump-fun/pump-sdk');
const { BN } = require('@coral-xyz/anchor');
const crypto = require('crypto');
const { Connection, Keypair, PublicKey, LAMPORTS_PER_SOL: SOL } = web3;
const T22 = new PublicKey('TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb');

const RPC = 'http://127.0.0.1:40899';
const conn = new Connection(RPC, 'confirmed');
const here = path.dirname(fileURLToPath(import.meta.url));
const prog = path.join(here, '..'), site = path.join(prog, '..'), run = path.join(here, '.run');
let pass = 0, total = 0;
const ok = (cond, name, extra = '') => { total++; if (cond) { pass++; console.log('  ok   ' + name); } else console.log('  FAIL ' + name + (extra ? '  ' + String(extra).slice(0, 1500) : '')); };
const lam = async a => BigInt(await conn.getBalance(new PublicKey(a), 'confirmed'));
const airdrop = async (k, s) => conn.confirmTransaction(await conn.requestAirdrop(k, s * SOL), 'confirmed');
const live = { out: '' };
const node = (file, args) => new Promise(res => {
  const p = spawn('node', [file, ...args], { cwd: prog, env: { ...process.env } });
  let out = '';
  live.out = '';
  p.stdout.on('data', d => { out += d; live.out += d; }); p.stderr.on('data', d => { out += d; live.out += d; });
  p.on('exit', code => res({ code, out }));
});
const OWN_CA = !!process.env.AP_OWN_CA;
const show = r => r.out.split('\n').filter(l => l.trim()).map(l => '      ' + l).join('\n');

const dev = Keypair.generate();
const devFile = path.join(run, 'dev-b58.txt');
fs.writeFileSync(devFile, bs58.encode(dev.secretKey) + '\n', { mode: 0o600 });
await airdrop(dev.publicKey, 60);
const keysDir = path.join(run, 'keys');
fs.rmSync(keysDir, { recursive: true, force: true });

const www = path.join(run, 'www');
fs.mkdirSync(www, { recursive: true });
const cfg = path.join(www, 'config.js');
fs.copyFileSync(path.join(site, 'config.js'), cfg);
fs.writeFileSync(path.join(www, 'coin.png'), Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64'));
const server = http.createServer((q, s) => { const f = path.join(www, path.basename((q.url || '/').split('?')[0])); if (fs.existsSync(f) && fs.statSync(f).isFile()) { s.writeHead(200); s.end(fs.readFileSync(f)); } else { s.writeHead(404); s.end(); } });
await new Promise(r => server.listen(0, '127.0.0.1', r));
const host = `http://127.0.0.1:${server.address().port}`;
const mintFile = path.join(run, 'root-mint.json');
fs.rmSync(mintFile, { force: true });
const ownMint = Keypair.generate();
const field = k => (new RegExp(`\\b${k}\\s*[:=]\\s*"([^"]*)"`).exec(fs.readFileSync(cfg, 'utf8')) || [])[1] || '';
if (OWN_CA) fs.writeFileSync(cfg, fs.readFileSync(cfg, 'utf8').replace(/(\bCA\s*[:=]\s*")[^"]*(")/, `$1${ownMint.publicKey.toBase58()}$2`));
const args = ['--url', RPC, '--keypair', devFile, '--config', cfg, '--host', host, '--keys-dir', keysDir, '--mint-key', mintFile, '--grind-secs', '5'];

/* launch */
const d0 = await lam(dev.publicKey);
const r1p = node('launch.mjs', args);
if (OWN_CA) {
  for (let i = 0; i < 900 && !live.out.includes('create it NOW'); i++) await new Promise(r => setTimeout(r, 500));
  ok(live.out.includes('create it NOW') && live.out.includes(ownMint.publicKey.toBase58()), 'own CA: launch.mjs asks for the create right after the deploy, naming the CA', live.out.slice(-800));
  const sdk = new P.PumpSdk();
  const ix = await sdk.createV2Instruction({ mint: ownMint.publicKey, name: 'Apostille', symbol: 'APOSTILLE', uri: `${host}/coin.json`, creator: dev.publicKey, user: dev.publicKey, mayhemMode: false });
  await makeSender(conn, dev.publicKey, { local: true, signer: dev, quiet: true })([ix, web3.SystemProgram.transfer({ fromPubkey: dev.publicKey, toPubkey: ownMint.publicKey, lamports: 20_000 })], 'own create', { extra: [ownMint] });
}
const r1 = await r1p;
ok(r1.code === 0 && r1.out.includes('done.'), 'launch.mjs runs to the end', show(r1));
const ap = makeAp(conn, dev.publicKey);
const { K, PID, m } = ap;
ok((await authorityOf(conn, PID))?.equals?.(dev.publicKey), 'apostille deployed by sol-ops (launch build), the dev is its upgrade authority');
const c = await ap.fetch('config', K.config);
ok(c && c.admin.equals(dev.publicKey) && c.dev.equals(dev.publicKey) && c.genesisRequired, 'init_config: admin and dev = the dev, genesis rule on');
ok(c && c.params.epochBatches === 512 && Number(c.params.feePerCall) === 50_000 && Number(c.params.cosignWindow) === 450 && Number(c.params.notaryDelay) === 9000 && c.params.opsBps === 5500, 'the launch parameters (fee 0.00005 SOL, 55/15/20/10, epochs of 512, cosign window 450, notary delay 9,000)');
const MINT = c ? c.rootMint : PublicKey.default;
if (OWN_CA) ok(MINT.equals(ownMint.publicKey) && !fs.existsSync(mintFile), "own CA: the root mint is the owner's CA, no mint key was ground");
ok(c && c.rootDecimals === 6, 'set_root_mint: the coin (6 decimals)');
ok(field('CA') === MINT.toBase58() && field('PROGRAM') === PID.toBase58(), 'config.js: CA (the root mint) and PROGRAM written');
const curve = await conn.getAccountInfo(P.bondingCurvePda(MINT));
ok(curve && new PublicKey(curve.data.subarray(49, 81)).equals(dev.publicKey), 'the coin is on pump.fun, created by the dev (creator fees 100% to it)');
const keyPub = n => new PublicKey(JSON.parse(fs.readFileSync(path.join(keysDir, `${n}.json`), 'utf8')).slice(32, 64));
ok(['notary', 'ops', 'witness', 'witness-2'].every(n => (fs.statSync(path.join(keysDir, `${n}.json`)).mode & 0o777) === 0o600), 'service keys made in the keys dir, chmod 600');
const W = await Promise.all(['witness', 'witness-2'].map(n => ap.fetch('witness', K.witness(keyPub(n)))));
ok(W.every(x => x && x.genesis && x.owner.equals(dev.publicKey) && Number(x.bond) === SOL / 10), 'two genesis witnesses registered by their own keys, bond 0.1 SOL each, owner = the dev');
const N = await ap.fetch('notary', K.notary(keyPub('notary')));
const logInfo = N ? await conn.getAccountInfo(N.batchLog) : null;
ok(N && N.status === 0 && N.grade === 0 && N.opsPayer.equals(keyPub('ops')) && logInfo && logInfo.owner.equals(PID) && logInfo.data.length === batchLogSpace('launch') && N.epochBatches === 512, `the grade B notary proposed with its BatchLog (${batchLogSpace('launch')} bytes, ${(logInfo ? logInfo.lamports / SOL : 0).toFixed(4)} SOL rent)`);
ok(await lam(keyPub('ops')) >= 200_000_000n, 'the ops float: 0.2 SOL');
const cost = d0 - await lam(dev.publicKey);
console.log(`       the launch cost the dev ${(Number(cost) / 1e9).toFixed(4)} SOL here (program rent, BatchLog, witness bonds, ops float, accounts, the coin)`);
fs.writeFileSync(path.join(run, OWN_CA ? 'own-ca-cost.txt' : 'launch-cost.txt'), `${(Number(cost) / 1e9).toFixed(4)}\n`);

const d1 = await lam(dev.publicKey);
const r2 = await node('launch.mjs', args);
ok(r2.code === 0 && await lam(dev.publicKey) === d1, 'a second run finds everything done and spends nothing', show(r2));
const r3 = await node('launch.mjs', ['--url', RPC, '--dry', '--as', dev.publicKey.toBase58(), '--config', cfg, '--host', host, '--keys-dir', keysDir, '--mint-key', mintFile]);
ok(r3.code === 0, 'launch.mjs --dry --as <dev> simulates without a key', show(r3));

/* a first day: a holder buys on the curve (Token-2022), opens a tab, refreshes the exemption from that account */
const user = Keypair.generate();
await airdrop(user.publicKey, 10);
const sendAs = kp => makeSender(conn, kp.publicKey, { local: true, signer: kp, quiet: true });
let dayOne = true;
try {
  const online = new P.OnlinePumpSdk(conn), sdk = new P.PumpSdk();
  const global = await online.fetchGlobal();
  const st = await online.fetchBuyState(MINT, user.publicKey, T22);
  const lamports = 200_000_000;
  const amount = P.getBuyTokenAmountFromSolAmount({ global, feeConfig: null, mintSupply: st.bondingCurve.tokenTotalSupply, bondingCurve: st.bondingCurve, amount: new BN(String(lamports)) });
  await sendAs(user)(await sdk.buyInstructions({ global, ...st, mint: MINT, user: user.publicKey, amount, solAmount: new BN(String(lamports)), slippage: 20, tokenProgram: T22 }), 'buy');
  const ata = PublicKey.findProgramAddressSync([user.publicKey.toBuffer(), T22.toBuffer(), MINT.toBuffer()], new PublicKey('ATokenGPvbdGVxr1b2hvZbsiqW5xWH25efTNsLJA8knL'))[0];
  const hash = [...crypto.createHash('sha256').update('session').digest()];
  await sendAs(user)([await m.openTab(new BN(0), new BN(50_000_000), hash, new BN(10_000_000), 0).accountsPartial({ owner: user.publicKey, config: K.config, tab: K.tab(user.publicKey, 0) }).instruction()], 'open tab');
  await sendAs(user)([await m.refreshExempt().accountsPartial({ payer: user.publicKey, config: K.config, tab: K.tab(user.publicKey, 0), holder: K.holder(user.publicKey), tokenAccount: ata }).instruction()], 'refresh');
  const h = await ap.fetch('holder', K.holder(user.publicKey));
  ok(h && h.tab.equals(K.tab(user.publicKey, 0)), 'day one: a buyer of 1,000,000+ $APOSTILLE (Token-2022 account) opens a tab and is exempt (refresh_exempt reads the account)');
} catch (e) { dayOne = false; console.log('       ' + e.message); }
ok(dayOne, 'day one ran');

/* closing from that live state */
const dry = await node('wind-down.mjs', ['--url', RPC, '--dry', '--as', dev.publicKey.toBase58(), '--keys-dir', keysDir]);
ok(dry.code === 0, 'wind-down.mjs --dry simulates', show(dry));
const u0 = await lam(user.publicKey), dd = await lam(dev.publicKey);
const w = await node('wind-down.mjs', ['--url', RPC, '--keypair', devFile, '--keys-dir', keysDir]);
ok(w.code === 0 && w.out.includes('the program owns no account'), 'wind-down.mjs closes everything in one run', show(w));
const shut = await authorityOf(conn, PID);
ok((await conn.getProgramAccounts(PID)).length === 0 && (shut === undefined || shut === 'closed'), 'the program owns nothing and is closed', String(shut));
ok(await lam(user.publicKey) - u0 >= 50_000_000n, "the tab owner got the tab's deposit and rent back");
ok((await Promise.all(['notary', 'ops', 'witness', 'witness-2'].map(n => lam(keyPub(n))))).every(b => b === 0n), 'our service keys hold nothing (swept to the dev)');
ok(await lam(dev.publicKey) > dd, `the dev got the program rent, BatchLog, witness bonds, pools and the ops float back (+${(Number(await lam(dev.publicKey) - dd) / 1e9).toFixed(4)} SOL)`);
const w2 = await node('wind-down.mjs', ['--url', RPC, '--keypair', devFile, '--keys-dir', keysDir]);
ok(w2.code === 0 && w2.out.includes('already closed'), 'a second wind-down has nothing to do', show(w2));

server.close();
fs.writeFileSync(path.join(run, OWN_CA ? 'own-ca.txt' : 'rehearse.txt'), `${pass}/${total}\n`);
console.log(`\napostille ${OWN_CA ? 'own-ca' : 'rehearse'}: ${pass}/${total}`);
process.exit(pass === total ? 0 : 1);
