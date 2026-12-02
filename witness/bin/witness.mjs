#!/usr/bin/env node
/* The Apostille witness. Anyone runs it (Docker one-liner in README.md):
     node witness/bin/witness.mjs --rpc <url[,url]> --log-store <https://mirror/log | local dir> --key <witness keypair.json>
                                  [--owner <payout pubkey>] [--program <id>] [--state witness/.data/state.json]
                                  [--interval 5000] [--once] [--no-vouch] [--no-prove] [--ark-pin <sha256hex,...>]
   It follows the program's events itself (no trust in our indexer), checks every batch, cosigns, vouches, proves faults.
   The key file is read, never printed; it pays its own transaction fees and the Witness account rent. */
import path from 'node:path';
import fs from 'node:fs';
import { args, logger, loop } from '../../log/lib/args.mjs';
import { storeFrom } from '../../log/lib/store.mjs';
import { Chain, keypairFromFile, loadIdl } from '../../log/lib/chain.mjs';
import { Indexer } from '../../indexer/lib/indexer.mjs';
import { Witness } from '../lib/witness.mjs';
import { amdPins } from '../lib/attest/index.mjs';

const root = path.resolve(new URL('../..', import.meta.url).pathname);
const a = args({
  rpc: { env: 'APOSTILLE_RPC', def: 'http://127.0.0.1:44899' }, program: { env: 'APOSTILLE_PROGRAM' }, logStore: { env: 'APOSTILLE_LOG_STORE', def: path.join(root, 'log/.data') },
  key: { env: 'APOSTILLE_WITNESS_KEY' }, owner: { env: 'APOSTILLE_WITNESS_OWNER' }, state: { env: 'APOSTILLE_WITNESS_STATE', def: path.join(root, 'witness/.data/state.json') },
  interval: { def: '5000' }, once: { flag: true }, noVouch: { flag: true }, noProve: { flag: true }, arkPin: { env: 'APOSTILLE_ARK_PINS' },
  intelRoot: { env: 'APOSTILLE_TEST_INTEL_ROOT' }, idl: { env: 'APOSTILLE_IDL' },
});
const log = logger('witness');
if (!a.key) { console.error('set --key (a Solana keypair file for this witness)'); process.exit(2); }
const idl = loadIdl(a.idl || undefined);
const chain = new Chain({ rpc: a.rpc, programId: a.program || idl.address, idl });
const key = keypairFromFile(a.key);
const stateDir = path.dirname(a.state);
const indexer = new Indexer({ chain, stateFile: path.join(stateDir, 'events.json') });
const attest = { arkPins: [...amdPins(), ...(a.arkPin ? a.arkPin.split(',') : [])] };
if (a.intelRoot) { attest.intelRoot = fs.readFileSync(a.intelRoot); log('TEST Intel root in use: only for the local drills'); }
const w = new Witness({ chain, store: storeFrom(a.logStore), key, owner: a.owner, indexer, stateFile: a.state, attest, vouch: !a.noVouch, prove: !a.noProve, log });
log(`witness ${w.me} (owner ${w.owner}) on ${a.rpc}, log store ${a.logStore}`);
await loop(async () => { const r = await w.step(); if (r.cosigned.length || r.refused.length || r.vouched.length) log(JSON.stringify({ cosigned: r.cosigned.length, refused: r.refused.length, vouched: r.vouched.length, proven: r.proven.length })); }, { interval: Number(a.interval), once: a.once, log });
