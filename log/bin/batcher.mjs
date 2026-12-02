#!/usr/bin/env node
/* The batcher (the only post_batch poster) and the epoch crank.
     node log/bin/batcher.mjs --rpc <url[,url]> --notary-key <keypair.json> [--payer <keypair.json>] [--store log/.data]
                              [--program <id>] [--interval 2000] [--once] [--no-crank]
   The notary key file is the lab / Grade B notary's (program: post_batch is signed by the notary). Keys are read, never printed. */
import path from 'node:path';
import { args, logger, loop } from '../lib/args.mjs';
import { DirStore } from '../lib/store.mjs';
import { Chain, keypairFromFile, loadIdl } from '../lib/chain.mjs';
import { Batcher, EpochCrank } from '../lib/batcher.mjs';

const root = path.resolve(new URL('../..', import.meta.url).pathname);
const a = args({
  rpc: { env: 'APOSTILLE_RPC', def: 'http://127.0.0.1:44899' }, program: { env: 'APOSTILLE_PROGRAM' }, store: { env: 'APOSTILLE_LOG_DIR', def: path.join(root, 'log/.data') },
  notaryKey: { env: 'APOSTILLE_NOTARY_KEY' }, notary: { env: 'APOSTILLE_NOTARY' }, payer: { env: 'APOSTILLE_BATCHER_PAYER' }, interval: { def: '2000' }, once: { flag: true }, noCrank: { flag: true },
  status: { def: path.join(root, 'log/.run/batcher.json') },
});
const log = logger('batcher');
if (!a.notaryKey && !(a.notary && a.payer)) { console.error('set --notary-key, or --notary <pubkey> with --payer when the program takes signed heads'); process.exit(2); }
const idl = loadIdl();
const chain = new Chain({ rpc: a.rpc, programId: a.program || idl.address, idl });
const notarySigner = a.notaryKey ? keypairFromFile(a.notaryKey) : null;
const payer = a.payer ? keypairFromFile(a.payer) : null;
const b = new Batcher({ chain, store: new DirStore(a.store), notary: a.notary, notarySigner, payer, statusFile: a.status, log });
const crank = new EpochCrank({ chain, payer: payer || notarySigner, log });
log(`notary ${b.notary} on ${a.rpc}`);
await loop(async () => { await b.step(); if (!a.noCrank) await crank.step(b.notary); }, { interval: Number(a.interval), once: a.once, log });
