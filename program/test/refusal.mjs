/* wind-down.mjs when a node will not list the program's accounts: it stops before the program is closed.
   A fake node on this machine, throwaway keys, no chain:  node test/refusal.mjs */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createRequire } from 'node:module';
import { fakeNode, REFUSALS, record, account, lands } from './fakenode.mjs';
const { Keypair, PublicKey } = createRequire(import.meta.url)('@solana/web3.js'), root = path.resolve(import.meta.dirname, '..'), dir = fs.mkdtempSync(path.join(os.tmpdir(), 'wind-refusal-'));
const IDL = JSON.parse(fs.readFileSync(path.join(root, 'idl/apostille.json'), 'utf8')), PID = new PublicKey(IDL.address), key = () => Keypair.generate().publicKey, admin = Keypair.generate();
const ctx = value => ({ context: { slot: 9 }, value }), rec = (n, v) => account(record(IDL, n, v), IDL.address), known = new Map(), config = PublicKey.findProgramAddressSync([Buffer.from('config')], PID)[0].toBase58();
let owned = [];
let poor = false;
const node = await fakeNode({ programAccounts: p => (p === IDL.address ? owned : []), other: (m, p) => (m === 'getAccountInfo' ? ctx(known.get(p[0]) || null) : m === 'getMultipleAccounts' ? ctx(p[0].map(k => known.get(k) || null)) : m === 'getBalance' ? ctx(5e9) : m === 'simulateTransaction' && poor ? { context: { slot: 9 }, value: { err: 'AccountNotFound', logs: [] } } : lands(node)(m)) });
const file = path.join(dir, 'k.json'); fs.writeFileSync(file, JSON.stringify([...admin.secretKey]), { mode: 0o600 });
const wind = (...more) => new Promise(done => { const p = spawn('node', [path.join(root, 'wind-down.mjs'), '--keypair', file, '--url', node.one, '--keys-dir', dir, ...more]); let out = ''; p.stdout.on('data', d => (out += d)); p.stderr.on('data', d => (out += d)); p.on('close', status => done({ status, out })); });
let r;
const go = () => wind('--keep-program');
for (const open of [true, false]) {
  const set = () => { if (open) known.set(config, rec('Config', { admin: admin.publicKey, dev: admin.publicKey, closing: true })); else known.delete(config); };
  for (const m of ['v2', 'v1']) { set(); node.mode = m; owned = []; node.sent = 0; r = await go(); assert.equal(r.status, 0, r.out); assert.match(r.out, /the program owns no account/); assert.equal(node.sent, open ? 1 : 0, r.out); }
  for (const m of REFUSALS) { set(); node.mode = m; node.sent = 0; r = await go(); assert.notEqual(r.status, 0, m + r.out); assert.doesNotMatch(r.out, /owns no account/, m); assert.equal(node.sent, 0, r.out); }
  console.log(`ok  ${open ? 'the program open' : 'the config gone'}: exit 0 only when the whole list was read and is empty; refused, busy or cut short: stopped, nothing sent`);
}
node.mode = 'v2'; owned = [{ pubkey: key().toBase58(), account: rec('Tab', {}) }]; r = await go(); assert.equal(r.status, 2, r.out); assert.match(r.out, /still owns 1 account/);
console.log('ok  an account left behind: exit 2, the program is not closed');
owned = []; poor = true; fs.writeFileSync(path.join(dir, 'ops.json'), JSON.stringify([...Keypair.generate().secretKey]), { mode: 0o600 });
r = await go(); assert.equal(r.status, 2, r.out); assert.match(r.out, /ops key: NOT swept/); console.log('ok  a service key that could not be swept: said, exit 2');
node.close(); fs.rmSync(dir, { recursive: true, force: true }); console.log('all good'); process.exit(0);
