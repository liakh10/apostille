#!/usr/bin/env node
/* The batcher (the only post_batch poster), the epoch crank and the settler, for one notary.
     node log/bin/batcher.mjs --rpc <url[,url]> --notary <pubkey> --payer <keypair.json> [--store log/.data] [--program <id>]
         [--gateway http://127.0.0.1:5891 --indexer indexer/.data/state.json [--settle-threshold 2000] [--settle-every <slots>]]
         [--alert-lag 300] [--interval 2000] [--once] [--no-crank]
   It posts each closed batch at the next step (the program has no on-chain spacing, A2-01) and logs an ALERT when the oldest
   unposted promise is older than --alert-lag slots. With --gateway it settles the tabs the gateway meters (A2-14):
   daily by slots, at once when a tab asks to close, and when the unsettled paid calls reach the threshold. --notary-key is only
   for program builds whose post_batch is signed by the notary. Keys are read, never printed. */
import path from 'node:path';
import fs from 'node:fs';
import { args, logger } from '../lib/args.mjs';
import { DirStore } from '../lib/store.mjs';
import { Chain, keypairFromFile, loadIdl } from '../lib/chain.mjs';
import { Batcher, EpochCrank } from '../lib/batcher.mjs';
import { Settler } from '../lib/settler.mjs';

const root = path.resolve(new URL('../..', import.meta.url).pathname);
const a = args({
  rpc: { env: 'APOSTILLE_RPC', def: 'http://127.0.0.1:44899' }, program: { env: 'APOSTILLE_PROGRAM' }, store: { env: 'APOSTILLE_LOG_DIR', def: path.join(root, 'log/.data') },
  notaryKey: { env: 'APOSTILLE_NOTARY_KEY' }, notary: { env: 'APOSTILLE_NOTARY' }, payer: { env: 'APOSTILLE_BATCHER_PAYER' }, interval: { def: '1000' }, once: { flag: true }, noCrank: { flag: true },
  status: { def: path.join(root, 'log/.run/batcher.json') }, alertLag: { def: '300' },
  gateway: { env: 'APOSTILLE_GATEWAY' }, indexer: { env: 'APOSTILLE_INDEXER_STATE', def: path.join(root, 'indexer/.data/state.json') },
  settleThreshold: { def: '2000' }, settleEvery: {},
});
const log = logger('batcher');
if (!a.notaryKey && !(a.notary && a.payer)) { console.error('set --notary <pubkey> with --payer (or --notary-key for an older program build)'); process.exit(2); }
const idl = loadIdl();
const chain = new Chain({ rpc: a.rpc, programId: a.program || idl.address, idl });
const notarySigner = a.notaryKey ? keypairFromFile(a.notaryKey) : null;
const payer = a.payer ? keypairFromFile(a.payer) : null;
const b = new Batcher({ chain, store: new DirStore(a.store), notary: a.notary, notarySigner, payer, statusFile: a.status, alertLag: BigInt(a.alertLag), log });
const crank = new EpochCrank({ chain, payer: payer || notarySigner, log });
const settler = a.gateway ? new Settler({ chain, notary: b.notary, gateway: a.gateway, payer: payer || notarySigner, stateFile: path.join(path.dirname(a.status), 'settler.json'),
  threshold: BigInt(a.settleThreshold), everySlots: a.settleEvery ? BigInt(a.settleEvery) : null, log }) : null;
const openTabs = () => { try { return Object.entries(JSON.parse(fs.readFileSync(a.indexer, 'utf8')).tabs || {}).filter(([, t]) => !t.closed).map(([k]) => k); } catch { return []; } };
const notaries = () => { try { return JSON.parse(fs.readFileSync(a.indexer, 'utf8')).notaries || []; } catch { return []; } };
const after = async () => { if (!a.noCrank) await crank.step(b.notary); if (settler) { await settler.step(openTabs()); await settler.freeMeters(openTabs(), notaries()); } };
log(`notary ${b.notary} on ${a.rpc}${settler ? `, settling through ${a.gateway}` : ''}`);
let stop = false;
for (const s of ['SIGINT', 'SIGTERM']) process.on(s, () => { stop = true; });
if (a.once) { await b.step(); await after(); } else await b.run({ intervalMs: Number(a.interval), stop: () => stop, after });
