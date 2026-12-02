#!/usr/bin/env node
/* The local log + API server on 127.0.0.1:5892: /log/* (this part) and /v1/* (devx's router, mounted when present).
     node log/bin/server.mjs [--port 5892] [--store log/.data] [--indexer indexer/.data/state.json] [--program <id>] */
import http from 'node:http';
import path from 'node:path';
import fs from 'node:fs';
import { args, logger } from '../lib/args.mjs';
import { DirStore } from '../lib/store.mjs';
import { LogService } from '../lib/server.mjs';

const root = path.resolve(new URL('../..', import.meta.url).pathname);
const a = args({
  port: { env: 'APOSTILLE_LOG_PORT', def: '5892' }, host: { def: '127.0.0.1' }, store: { env: 'APOSTILLE_LOG_DIR', def: path.join(root, 'log/.data') },
  indexer: { env: 'APOSTILLE_INDEXER_STATE', def: path.join(root, 'indexer/.data/state.json') }, program: { env: 'APOSTILLE_PROGRAM' }, noV1: { flag: true },
});
const log = logger('log-server');
const program = a.program || (() => { try { return JSON.parse(fs.readFileSync(path.join(root, 'program/idl/apostille.json'), 'utf8')).address; } catch { return null; } })();
if (!program) { console.error('set --program or APOSTILLE_PROGRAM (no program/idl/apostille.json yet)'); process.exit(2); }
const svc = new LogService({ store: new DirStore(a.store), programId: program, indexerFile: a.indexer });
let v1 = null;
if (!a.noV1) {
  try {
    const [{ serveV1 }, { sourceFromEnv }] = await Promise.all([import(path.join(root, 'api/v1/_http.js')), import(path.join(root, 'api/v1/_source.js'))]);
    const source = sourceFromEnv({ ...process.env, APOSTILLE_LOG_DIR: a.store, APOSTILLE_INDEXER_STATE: a.indexer });
    v1 = (req, res) => serveV1(req, res, source);
  } catch (e) { log(`/v1 not mounted: ${e.message}`); }
}
http.createServer(async (req, res) => {
  if (await svc.handle(req, res)) return;
  if (v1 && req.url.startsWith('/v1')) return v1(req, res);
  res.writeHead(404, { 'content-type': 'application/json' }); res.end('{"error":{"code":"NOT_FOUND","message":"try /log/head or /v1/stats"}}');
}).listen(Number(a.port), a.host, () => log(`http://${a.host}:${a.port} (/log${v1 ? ', /v1' : ''}) store ${a.store}`));
