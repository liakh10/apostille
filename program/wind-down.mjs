/* Closing Apostille, run with the dev wallet (the admin and the program's upgrade authority). One run, at any moment, no waiting on
   anyone; a second run says there is nothing to do:
     1. close_begin: no new tab, top-up, witness, notary, measurement or batch from now on
     2. every tab closed at once: what it holds and its rent to its owner
     3. every witness closed: its earnings, bond and rent to its owner
     4. every holder record, epoch, notary (with its BatchLog: bond and ops earnings to its ops payer) and measurement closed, rents to
        whoever paid them
     5. close_config: the witness pool, the Fidelity Fund, the treasury and the config to the dev; the program owns nothing
     6. our service keys (~/.config/apostille/ ops, notary, witness, witness-2) send what they hold to the dev
     7. the program closed through sol-ops (its rent back to the dev); --keep-program skips this
   Nobody's money stays in Apostille: every tab's deposit goes back to its owner, every witness's bond and earnings to its owner.

     node program/wind-down.mjs --keypair ~/keys/apostille-dev.json
     node program/wind-down.mjs --dry --as <dev pubkey>       what it would do, nothing sent
     --url http://127.0.0.1:<port> [--keys-dir <dir>] for a local chain */
import fs from 'node:fs';
import path from 'node:path';
import { web3, flag, has, home, sol, t, guard, pickUrl, isLocal, connOf, loadKey, makeAp, makeSender, solOps, authorityOf, hideKey } from './ops.mjs';
guard();
const { PublicKey, SystemProgram } = web3;

const DRY = has('dry');
const url = await pickUrl();
const LOCAL = isLocal(url);
const conn = connOf(url);
const keyFile = home(flag('keypair', '~/keys/apostille-dev.json'));
const KEYS = home(flag('keys-dir', '~/.config/apostille'));
let signer = null, dev;
if (DRY) dev = new PublicKey(flag('as'));
else { try { signer = loadKey(keyFile); } catch { console.log('\n  could not read the dev key file (pass --keypair)\n'); process.exit(1); } dev = signer.publicKey; }
const ap = makeAp(conn, dev);
const { K, PID, m } = ap;
const start = DRY ? 0 : await conn.getBalance(dev, 'confirmed');
const send = makeSender(conn, dev, { local: LOCAL, dry: DRY, signer });
console.log(`\n  closing Apostille · program ${PID.toBase58()}\n  dev ${dev.toBase58()} (${sol(start)} SOL)${DRY ? ' (simulation)' : ''}${LOCAL ? ' · local' : ''}`);
const run = async (ixs, label, units = 400_000) => { try { return await send(ixs, label, { units }); } catch (e) { console.log('  ' + e.message.split('\n')[0]); if (!DRY) process.exit(1); return null; } };
// the program's accounts by type (connOf reads lists whole, or throws)
const all = async kind => { try { return await ap.program.account[kind].all(); } catch (e) { console.log(`  could not list ${kind} accounts (${String(e.message).slice(0, 80)}): stopped, run again with a node that lists program accounts (--url)`); process.exit(1); } };

// FZ-15: "no config account" and "could not read it" are different: only the first means closed
let c = null;
{
  let info;
  try { info = await conn.getAccountInfo(K.config, 'confirmed'); } catch (e) { console.log(`  could not read the config (${String(e.message).slice(0, 120)}): stopped, nothing sent\n`); process.exit(1); }
  if (info) { try { c = ap.program.coder.accounts.decode('config', info.data); } catch (e) { console.log(`  the config does not decode with this IDL (${String(e.message).slice(0, 120)}): stopped\n`); process.exit(1); } }
}
if (!c) console.log('  no config: the program state is already closed');
else {
  if (!c.admin.equals(dev)) { console.log(`  the admin is ${c.admin.toBase58()}, not this wallet: stopped\n`); process.exit(1); }
  const admin = { admin: dev, config: K.config };
  /* 1 */
  if (!c.closing) await run([await m.closeBegin().accountsPartial(admin).instruction()], 'close_begin: no new tab, witness, notary or batch');
  else console.log('  closing already begun');
  // in a dry run close_begin was only simulated: the steps that need it are listed, not simulated
  const live = DRY && !c.closing;
  const list = (label, n) => console.log(`  ${label}: ${n} would be closed`);
  /* 2 */
  const tabs = await all('tab');
  if (live) list('tabs (deposits back to their owners)', tabs.length);
  else for (const x of tabs) await run([await m.closeTab().accountsPartial({ config: K.config, tab: x.publicKey, owner: x.account.owner }).instruction()], `tab ${x.publicKey.toBase58().slice(0, 8)}… closed: ${sol(BigInt(x.account.deposit.toString()) - BigInt(x.account.settled.toString()))} SOL + rent to ${x.account.owner.toBase58().slice(0, 8)}…`);
  /* 3 */
  const ws = await all('witness');
  if (live) list('witnesses (bond + earnings to their owners)', ws.length);
  else for (const x of ws) await run([await m.closeWitness().accountsPartial({ authority: dev, config: K.config, witness: x.publicKey, owner: x.account.owner, witnessPool: K.pool(1) }).instruction()], `witness ${x.account.key.toBase58().slice(0, 8)}… closed: bond ${sol(x.account.bond)} + earned ${sol(x.account.earned)} SOL to its owner`);
  /* 4 */
  const hs = await all('holder'), es = await all('epoch'), ns = await all('notary'), ms = await all('measurement');
  if (live) { list('holder records', hs.length); list('epochs', es.length); list('notaries (with their BatchLogs)', ns.length); list('measurements', ms.length); }
  else {
    for (const x of hs) await run([await m.closeHolder().accountsPartial({ authority: dev, config: K.config, holder: x.publicKey, payer: x.account.payer }).instruction()], `holder record of ${x.account.owner.toBase58().slice(0, 8)}… closed`);
    for (const x of es) await run([await m.closeEpoch().accountsPartial({ ...admin, epoch: x.publicKey, payer: x.account.payer }).instruction()], `epoch ${x.account.n} of ${x.account.notary.toBase58().slice(0, 8)}… closed`);
    for (const x of ns) await run([await m.closeNotary().accountsPartial({ ...admin, notary: x.publicKey, opsPayer: x.account.opsPayer, batchLog: x.account.batchLog, payer: x.account.payer }).instruction()], `notary ${x.account.key.toBase58().slice(0, 8)}… and its BatchLog closed (bond + ops ${sol(BigInt(x.account.bond.toString()) + BigInt(x.account.opsEarned.toString()))} SOL to its ops payer)`);
    for (const x of ms) await run([await m.closeMeasurement().accountsPartial({ ...admin, measurement: x.publicKey, payer: x.account.payer }).instruction()], 'measurement closed');
  }
  /* 5 */
  if (live) console.log('  close_config: the pools and the config to the dev (after the above)');
  else {
    const fund = await conn.getBalance(K.pool(2));
    await run([await m.closeConfig().accountsPartial({ ...admin, witnessPool: K.pool(1), fidelity: K.pool(2), treasury: K.pool(3), dev: c.dev }).instruction()], `close_config: the pools (Fidelity Fund ${sol(fund)} SOL) and the config to the dev`);
  }
}
if (!DRY) {
  let left;
  try { left = await conn.getProgramAccounts(PID, { dataSlice: { offset: 0, length: 0 } }); }
  catch (e) { console.log(`  STOPPED: could not read what the program still owns (${hideKey(e.message).slice(0, 120)}); the program is not closed. Run again with a node that lists program accounts (--url).\n`); process.exit(2); }
  if (left.length) { console.log(`  STOPPED: the program still owns ${left.length} account(s); the program is not closed. Run again (or look at them) before closing it.\n`); process.exit(2); }
  console.log('  the program owns no account');
}

/* 6: our service keys send what they hold to the dev */
let undone = 0;
for (const n of ['ops', 'notary', 'witness', 'witness-2']) {
  const f = path.join(KEYS, `${n}.json`);
  if (!fs.existsSync(f)) continue;
  const kp = loadKey(f);
  const bal = await conn.getBalance(kp.publicKey, 'confirmed');
  if (bal <= 5000) continue;
  if (DRY) { console.log(`  ${n} key: ${sol(bal)} SOL would go to the dev`); continue; }
  await makeSender(conn, kp.publicKey, { local: LOCAL, signer: kp })([SystemProgram.transfer({ fromPubkey: kp.publicKey, toPubkey: dev, lamports: bal - 5000 - (LOCAL ? 0 : 1000) })], `${n} key: ${sol(bal - 5000)} SOL to the dev`, { units: 1000 }).catch(e => { undone++; console.log(`  ${n} key: NOT swept: ${e.message.split('\n')[0]}`); });
}

/* 7 */
if (!has('keep-program')) {
  const auth = await authorityOf(conn, PID);
  if (auth === undefined || auth === 'closed') console.log('  program: already closed');
  else if (DRY) console.log('  program: would be closed through sol-ops (its rent back to the dev)');
  else {
    console.log(`  ${t()}  sol-ops close apostille…`);
    const r = solOps('close', keyFile, url);
    console.log(r.tail);
    if (r.status !== 0) { undone++; console.log('  the program is NOT closed'); }
  }
}
if (!DRY) console.log(`\n  done: ${sol((await conn.getBalance(dev, 'confirmed')) - start)} SOL back to the dev in this run${undone ? `; ${undone} step(s) NOT done, run this again` : ''}\n`);
process.exit(undone ? 2 : 0);
