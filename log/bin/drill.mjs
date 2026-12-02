#!/usr/bin/env node
/* A fault drill on the local stack (the lab hook). Makes a fresh Grade B notary, bonds it with a settled tab, makes it misbehave on
   purpose, proves the fault on chain, prints what happened. Local validators only.
     node log/bin/drill.mjs [--kind omission|equivocation|late|all] [--rpc http://127.0.0.1:44899] [--run <dir>] [--store <dir>] [--json]
   With --json the last stdout line is one JSON object:
     {ok, drills:[{drill, forged, prove, sig, kind, notary, seq, bounty_lamports, forfeited_lamports, bounty_to, prover, slot}], rpc, ms}
   The chain needs the program with a config, or the upgrade authority key in --run (log/test/e2e/chain.sh makes both). */
import path from 'node:path';
import { args } from '../lib/args.mjs';
import { DrillKit } from '../lib/drillkit.mjs';
import { Indexer } from '../../indexer/lib/indexer.mjs';
import { Witness } from '../../witness/lib/witness.mjs';

const a = args({
  kind: { def: 'omission' }, rpc: { env: 'APOSTILLE_RPC', def: 'http://127.0.0.1:44899' }, json: { flag: true },
  run: { env: 'APOSTILLE_VERIFIER_RUN', def: '/Users/artem/Desktop/sol/scratchpad/apostille-verifier/run' }, store: { env: 'APOSTILLE_DRILL_STORE' },
});
const t0 = Date.now();
const say = m => { if (!a.json) process.stdout.write(m + '\n'); else process.stderr.write(m + '\n'); };
const out = { ok: false, rpc: a.rpc, drills: [] };
const replacer = (k, v) => (typeof v === 'bigint' ? v.toString() : v);
try {
  const kinds = a.kind === 'all' ? ['omission', 'equivocation', 'late'] : [a.kind];
  if (!kinds.every(k => ['omission', 'equivocation', 'late'].includes(k))) throw new Error(`unknown --kind ${a.kind}`);
  const kit = new DrillKit({ rpc: a.rpc, run: a.run, storeDir: a.store, log: say });
  await kit.ensureConfig();
  const witness = () => new Witness({ chain: kit.chain, store: kit.store, key: kit.K.w1, owner: kit.K.w1owner.publicKey.toBase58(),
    indexer: new Indexer({ chain: kit.chain, stateFile: path.join(a.run, 'data', 'drill-w1-events.json') }), stateFile: path.join(a.run, 'data', 'drill-w1.json') });
  for (const k of kinds) {
    say(`drill ${k}…`);
    const r = k === 'equivocation' ? await kit.equivocation(witness()) : await kit[k]();
    out.drills.push(r);
    say(`${k}: ${r.prove} paid ${r.bounty_lamports} lamports to ${r.bounty_to} (${r.sig})`);
  }
  out.ok = true;
} catch (e) { out.error = `${e.code ? e.code + ': ' : ''}${e.message}`; process.exitCode = 1; }
out.ms = Date.now() - t0;
process.stdout.write((a.json ? JSON.stringify(out, replacer) : JSON.stringify(out, replacer, 1)) + '\n');
