#!/usr/bin/env node
/* The indexer: program events → indexer/.data/state.json (what api/v1 reads).
     node indexer/bin/indexer.mjs --rpc <url[,url]> [--program <id>] [--state indexer/.data/state.json] [--interval 2000] [--once] */
import path from 'node:path';
import { args, logger, loop } from '../../log/lib/args.mjs';
import { Chain, loadIdl } from '../../log/lib/chain.mjs';
import { Indexer } from '../lib/indexer.mjs';

const root = path.resolve(new URL('../..', import.meta.url).pathname);
const a = args({
  rpc: { env: 'APOSTILLE_RPC', def: 'http://127.0.0.1:44899' }, program: { env: 'APOSTILLE_PROGRAM' },
  state: { env: 'APOSTILLE_INDEXER_STATE', def: path.join(root, 'indexer/.data/state.json') }, interval: { def: '2000' }, once: { flag: true },
});
const log = logger('indexer');
const idl = loadIdl();
const ix = new Indexer({ chain: new Chain({ rpc: a.rpc, programId: a.program || idl.address, idl }), stateFile: a.state, log });
await loop(() => ix.poll(), { interval: Number(a.interval), once: a.once, log });
