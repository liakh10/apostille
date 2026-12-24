// Configuration from the environment (bin/gateway.mjs and the enclave image read the same names; see README.md).
import path from 'node:path';
import fs from 'node:fs';
import os from 'node:os';
import { fileURLToPath } from 'node:url';
import { loadNotary } from './notary.mjs';
import { loadPq } from './pq.mjs';
import { NotaryLog } from './log.mjs';
import { Clock } from './clock.mjs';
import { Meter, FileTabSource } from './meter.mjs';
import { ChainTabSource } from './chain.mjs';
import { labBudget } from './budget.mjs';
import { X402, loadSettler } from './x402.mjs';
import { createGateway } from './server.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
export const REPO = path.resolve(here, '../..');
export const ZERO_PROGRAM = '11111111111111111111111111111111';

/** The cluster domain (A2-09): getGenesisHash, and every RPC of the pool must agree on it. */
export async function genesisHash(rpcs) {
  const hs = await Promise.all(rpcs.map(async u => { const r = await fetch(u, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'getGenesisHash' }), signal: AbortSignal.timeout(8000) }); return (await r.json()).result; }));
  if (!hs[0] || hs.some(h => h !== hs[0])) throw Error('config: the RPCs disagree on (or did not give) the genesis hash');
  return hs[0];
}

export async function fromEnv(env = process.env, extra = {}) {
  const grade = env.APOSTILLE_GRADE || 'B';
  const lab = env.APOSTILLE_LAB === '1';
  const rpcList = (env.APOSTILLE_RPCS || 'http://127.0.0.1:42899').split(',').map(s => s.trim()).filter(Boolean);
  const notary = await loadNotary({
    grade,
    domain: env.APOSTILLE_DOMAIN || extra.domain || await genesisHash(rpcList),
    keyFile: env.APOSTILLE_NOTARY_KEY || path.join(os.homedir(), '.config/apostille/notary-lab.json'),
    programId: env.APOSTILLE_PROGRAM_ID || ZERO_PROGRAM,
    dstackSocket: env.APOSTILLE_DSTACK_SOCKET,
    quoteSource: extra.quoteSource,
    pq: extra.pq || await loadPq(env.APOSTILLE_PQ_KEY), // no key, no gateway: a receipt without it does not verify
  });
  const dataDir = env.APOSTILLE_DATA || path.join(REPO, 'log/.data');
  const log = new NotaryLog({ dir: dataDir, notary, batchSlots: Number(env.APOSTILLE_BATCH_SLOTS || 150), maxLeaves: Number(env.APOSTILLE_MAX_LEAVES || 4096), firstSeq: BigInt(env.APOSTILLE_FIRST_SEQ || 0) });
  const rpcs = (env.APOSTILLE_RPCS || 'http://127.0.0.1:42899').split(',').map(s => s.trim()).filter(Boolean);
  const clock = extra.clock || new Clock({
    rpcs, minAgree: Number(env.APOSTILLE_MIN_RPCS || (lab ? 1 : 2)), tolerance: Number(env.APOSTILLE_SLOT_TOLERANCE || 2),
    maxAgeMs: Number(env.APOSTILLE_MAX_CLOCK_AGE_MS || 20_000), intervalMs: Number(env.APOSTILLE_CLOCK_INTERVAL_MS || 2_000),
    onTick: t => log.tick(t.slot),
  });
  const chainTabs = !extra.tabs && env.APOSTILLE_TABS === 'chain' ? new ChainTabSource({ rpc: env.APOSTILLE_PROGRAM_RPC || rpcs[0], programId: notary.programId }) : null;
  // before every batch the notary's status is read afresh (A2-24), so a head is never signed on a stale "active"
  if (chainTabs) log.onClose = () => { chainTabs.notaryState(notary.pub, { fresh: true }).catch(() => {}); };
  const meter = new Meter({
    dir: env.APOSTILLE_METER_DIR || path.join(dataDir, 'meter', notary.pubB58),
    notary, notaryIndex: env.APOSTILLE_NOTARY_INDEX !== undefined ? Number(env.APOSTILLE_NOTARY_INDEX) : null,
    tabs: extra.tabs || (chainTabs
      ? chainTabs
      : new FileTabSource(env.APOSTILLE_TABS_FILE || path.join(dataDir, 'tabs.json'), { notaryIndex: Number(env.APOSTILLE_NOTARY_INDEX || 0) })),
    configFee: BigInt(env.APOSTILLE_FEE_LAMPORTS || 50_000), exemptQuota: Number(env.APOSTILLE_EXEMPT_QUOTA || 2000),
    maxUnsettled: Number(env.APOSTILLE_MAX_UNSETTLED || 4000),
    reserveCalls: Number(env.APOSTILLE_RESERVE_CALLS || 200), reserveLowCalls: Number(env.APOSTILLE_RESERVE_LOW_CALLS || 50),
  });
  const payments = env.APOSTILLE_X402_PAY_TO ? new X402({
    payTo: env.APOSTILLE_X402_PAY_TO, payToAccount: env.APOSTILLE_X402_PAY_TO_ACCOUNT, mint: env.APOSTILLE_X402_MINT, decimals: Number(env.APOSTILLE_X402_DECIMALS || 6),
    price: BigInt(env.APOSTILLE_X402_PRICE || 10_000), network: env.APOSTILLE_X402_NETWORK || 'solana-localnet',
    rpc: env.APOSTILLE_X402_RPC || rpcs[0],
    settler: extra.settler || (env.APOSTILLE_X402_SETTLER_KEY ? loadSettler(env.APOSTILLE_X402_SETTLER_KEY) : undefined), origin: env.APOSTILLE_PUBLIC_ORIGIN || 'http://127.0.0.1:5891',
  }) : null;
  const overrides = env.APOSTILLE_UPSTREAM_OVERRIDES ? JSON.parse(env.APOSTILLE_UPSTREAM_OVERRIDES) : undefined;
  const budget = lab && env.APOSTILLE_BUDGET_USD ? labBudget({
    ledger: env.APOSTILLE_LEDGER || path.resolve(REPO, '../_x/flagship3/MODEL_LEDGER.tsv'), agent: env.APOSTILLE_BUDGET_AGENT || 'gateway',
    usd: Number(env.APOSTILLE_BUDGET_USD), purpose: env.APOSTILLE_BUDGET_PURPOSE || 'apostille gateway lab',
  }) : null;
  const gw = createGateway({
    notary, log, clock, meter, payments, lab, open: env.APOSTILLE_OPEN === '1', overrides, budget,
    notaryState: chainTabs ? () => chainTabs.notaryState(notary.pub) : undefined,
    lagSoftSlots: Number(env.APOSTILLE_LAG_SOFT_SLOTS || 300), lagHardSlots: Number(env.APOSTILLE_LAG_HARD_SLOTS || 450),
    tls: env.APOSTILLE_TLS_CERT_FILE ? { cert: fs.readFileSync(env.APOSTILLE_TLS_CERT_FILE), key: fs.readFileSync(env.APOSTILLE_TLS_KEY_FILE) } : undefined,
    port: Number(env.APOSTILLE_PORT || 5891), host: env.APOSTILLE_HOST || '127.0.0.1', accessLog: extra.accessLog,
  });
  return gw;
}
