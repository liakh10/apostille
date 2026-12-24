// Where /v1 reads from (CONTRACT §9). Two layers, both plain data:
//  - the log store (gateway writes, CONTRACT §6): per batch the leaves, receipts, promises, the signed head, ids, opt-in plaintext;
//  - the indexer state (verifier part, event-sourced, CONTRACT §6-§7): which batches landed on chain, cosigns, counters, tabs,
//    notaries, witnesses, programs that called `verify`, faults.
// `memorySource` holds both in memory (tests, lab); `filesSource` reads the local layout:
//    <logDir>/<notary_b58>/<seq>/{leaves.bin, receipts.bin, promises.bin, issue.bin, head.json, ids.bin|ids.jsonl, published.jsonl?}
//    <indexerFile> = JSON (shape: INDEXER_SHAPE below)
import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";

export const INDEXER_SHAPE = {
  slot: "number: the last slot the indexer has seen",
  program_id: "base58",
  domain: "base58: the cluster genesis hash (Config.domain)",
  config: "{ calls_paid, calls_exempt, tokens_in, tokens_out, batches, epochs, faults, witness_quorum, fee_lamports }",
  pools: "{ ops, witness_pool, fidelity, treasury } lamports",
  batches: "{ '<notary>/<seq>': { slot, tx, root, size, first_after_slot, last_after_slot, cosigns: [{ witness, slot }] } }",
  epochs: "{ '<notary>/<n>': { root, first_seq, last_seq, slot } }",
  notaries: "[{ pubkey, grade, status, measurement, activate_after_slot, faulted_slot?, next_seq }]",
  witnesses: "[{ pubkey, owner, earned, last_cosigned_seq, cosigns }]",
  tabs: "{ '<tab address>': { owner, id, mint, deposit, settled, daily_cap, exempt_until_slot, close_requested_slot, closed, meters?: [{ notary (index + 1, 0 = free), paid, exempt, tokens_in, tokens_out, reserved, charged }] } }",
  programs: "{ '<program id>': { calls, first_slot, last_slot } }",
  feeds: "[{ id, name, url, tab, slot, sig }]",
};

const sha = (...parts) => {
  const h = crypto.createHash("sha256");
  for (const p of parts) h.update(p);
  return h.digest();
};

/** RFC 9162 tree as levels (an unpaired last node is promoted): same root and paths as the recursive definition. */
export function buildTree(leaves) {
  const levels = [leaves.map((l) => Buffer.from(l))];
  while (levels[levels.length - 1].length > 1) {
    const cur = levels[levels.length - 1];
    const next = [];
    for (let i = 0; i < cur.length; i += 2) next.push(i + 1 < cur.length ? sha(Buffer.from([1]), cur[i], cur[i + 1]) : cur[i]);
    levels.push(next);
  }
  return levels;
}
export const treeRoot = (levels) => (levels[0].length === 0 ? sha(Buffer.alloc(0)) : levels[levels.length - 1][0]);
export function treePath(levels, index) {
  const out = [];
  let i = index;
  for (let l = 0; l < levels.length - 1; l++) {
    const sib = i ^ 1;
    if (sib < levels[l].length) out.push(levels[l][sib]);
    i >>= 1;
  }
  return out;
}

/** One batch as the gateway wrote it. Receipts carry a u16 length prefix each. */
export function parseBatchFiles({ leavesBin, receiptsBin, promisesBin, issueBin, head, ids, published }) {
  const n = leavesBin.length / 32;
  if (!Number.isInteger(n)) throw new Error("leaves.bin is not a multiple of 32 bytes");
  const leaves = Array.from({ length: n }, (_, i) => leavesBin.subarray(i * 32, i * 32 + 32));
  const receipts = [];
  let o = 0;
  while (o < receiptsBin.length) {
    const len = receiptsBin.readUInt16LE(o);
    receipts.push(receiptsBin.subarray(o + 2, o + 2 + len));
    o += 2 + len;
  }
  const promises = Array.from({ length: promisesBin.length / 64 }, (_, i) => promisesBin.subarray(i * 64, i * 64 + 64));
  const issue = issueBin ? Array.from({ length: Math.floor(issueBin.length / 8) }, (_, i) => issueBin.readBigUInt64LE(i * 8).toString()) : [];
  return { head, leaves, receipts, promises, issue, ids: ids ?? [], published: published ?? {} };
}

/**
 * A source over in-memory batches: [{ notary, seq, head, leaves[Buffer], receipts[Buffer], promises[Buffer], ids[string], published{index: obj} }]
 * and an indexer state object.
 */
export function memorySource({ batches = [], indexer = {}, feedsFile } = {}) {
  const state = { batches: new Map(), byId: new Map(), byLeaf: new Map(), order: [] };
  const addBatch = (b) => {
    const key = `${b.notary}/${b.seq}`;
    const tree = buildTree(b.leaves);
    const entry = { ...b, tree, root: treeRoot(tree) };
    state.batches.set(key, entry);
    b.leaves.forEach((leaf, i) => {
      const ref = { key, index: i };
      state.byLeaf.set(Buffer.from(leaf).toString("hex"), ref);
      if (b.ids[i]) state.byId.set(b.ids[i], ref);
      state.order.push(ref);
    });
  };
  for (const b of batches) addBatch(b);
  let ix = indexer;
  const feeds = [...(ix.feeds ?? [])];
  return {
    kind: "memory",
    addBatch,
    setIndexer(x) {
      ix = x;
    },
    indexer: () => ix,
    batch: (notary, seq) => state.batches.get(`${notary}/${seq}`) ?? null,
    batches: () => [...state.batches.values()],
    lookup(idOrLeaf) {
      const ref = state.byId.get(idOrLeaf) ?? state.byLeaf.get(String(idOrLeaf).toLowerCase());
      return ref ? { batch: state.batches.get(ref.key), index: ref.index } : null;
    },
    /** newest first: [{batch, index}] */
    *iterate() {
      const all = [...state.batches.values()].sort((a, b) => (BigInt(b.seq) > BigInt(a.seq) ? 1 : BigInt(b.seq) < BigInt(a.seq) ? -1 : a.notary < b.notary ? -1 : 1));
      for (const batch of all) for (let i = batch.leaves.length - 1; i >= 0; i--) yield { batch, index: i };
    },
    feeds: () => feeds,
    addFeed(f) {
      const i = feeds.findIndex((x) => x.tab === f.tab);
      if (i >= 0) feeds.splice(i, 1);
      feeds.unshift(f);
      return f;
    },
  };
}

const B58 = "123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz";
function b58(buf) {
  let x = BigInt("0x" + (Buffer.from(buf).toString("hex") || "0"));
  let s = "";
  while (x > 0n) {
    s = B58[Number(x % 58n)] + s;
    x /= 58n;
  }
  for (const byte of buf) {
    if (byte !== 0) break;
    s = "1" + s;
  }
  return s;
}

/** Apostille-Id handles in index order: ids.bin (16 bytes each, base58 on the wire; verifier 12-02), or ids.txt lines. */
function readIds(bd) {
  const bin = path.join(bd, "ids.bin");
  if (fs.existsSync(bin)) {
    const b = fs.readFileSync(bin);
    return Array.from({ length: Math.floor(b.length / 16) }, (_, i) => b58(b.subarray(i * 16, i * 16 + 16)));
  }
  const jl = path.join(bd, "ids.jsonl");
  if (fs.existsSync(jl)) {
    const ids = [];
    for (const line of fs.readFileSync(jl, "utf8").split("\n").filter(Boolean)) {
      const x = JSON.parse(line);
      if (Number.isInteger(x.index) && typeof x.id === "string") ids[x.index] = x.id;
    }
    return ids;
  }
  const txt = path.join(bd, "ids.txt");
  return fs.existsSync(txt) ? fs.readFileSync(txt, "utf8").split("\n").filter(Boolean) : [];
}

function readJsonMaybe(p, fallback) {
  try {
    return JSON.parse(fs.readFileSync(p, "utf8"));
  } catch {
    return fallback;
  }
}

/** Read the local log store and the indexer state file, re-reading batches whose head.json changed. */
export function filesSource({ logDir, indexerFile, feedsFile }) {
  const mem = memorySource({ indexer: readJsonMaybe(indexerFile, {}) });
  const seen = new Map();
  let lastScan = 0;
  const feeds = feedsFile ? readJsonMaybe(feedsFile, []) : [];
  function scan(force = false) {
    const now = Date.now();
    if (!force && now - lastScan < 500) return;
    lastScan = now;
    mem.setIndexer(readJsonMaybe(indexerFile, {}));
    if (!logDir || !fs.existsSync(logDir)) return;
    for (const notary of fs.readdirSync(logDir)) {
      const nd = path.join(logDir, notary);
      if (!fs.statSync(nd).isDirectory()) continue;
      for (const seq of fs.readdirSync(nd)) {
        const bd = path.join(nd, seq);
        const headPath = path.join(bd, "head.json");
        if (!fs.existsSync(headPath)) continue; // head.json is written last: the batch is closed
        const m = fs.statSync(headPath).mtimeMs;
        if (seen.get(bd) === m) continue;
        seen.set(bd, m);
        const head = readJsonMaybe(headPath, null);
        if (!head) continue;
        const ids = readIds(bd);
        const published = {};
        const pubPath = path.join(bd, "published.jsonl");
        if (fs.existsSync(pubPath))
          for (const line of fs.readFileSync(pubPath, "utf8").split("\n").filter(Boolean)) {
            const p = JSON.parse(line);
            published[p.index] = { salt: p.salt, request: p.request, response: p.response };
          }
        const parsed = parseBatchFiles({
          leavesBin: fs.readFileSync(path.join(bd, "leaves.bin")),
          receiptsBin: fs.readFileSync(path.join(bd, "receipts.bin")),
          promisesBin: fs.readFileSync(path.join(bd, "promises.bin")),
          issueBin: fs.existsSync(path.join(bd, "issue.bin")) ? fs.readFileSync(path.join(bd, "issue.bin")) : null,
          head,
          ids,
          published,
        });
        mem.addBatch({
          notary,
          seq: String(head.seq ?? seq),
          ...parsed,
          pq: (i) => {
            const f = path.join(bd, "pq", `${i}.sig`);
            return fs.existsSync(f) ? fs.readFileSync(f) : null;
          },
        });
      }
    }
  }
  return {
    kind: "files",
    indexer: () => (scan(), mem.indexer()),
    batch: (n, s) => (scan(), mem.batch(n, s)),
    batches: () => (scan(), mem.batches()),
    lookup: (x) => (scan(), mem.lookup(x)),
    iterate: () => (scan(), mem.iterate()),
    feeds: () => feeds,
    addFeed(f) {
      const i = feeds.findIndex((x) => x.tab === f.tab);
      if (i >= 0) feeds.splice(i, 1);
      feeds.unshift(f);
      if (feedsFile) {
        fs.mkdirSync(path.dirname(feedsFile), { recursive: true });
        fs.writeFileSync(feedsFile, JSON.stringify(feeds, null, 1));
      }
      return f;
    },
    rescan: () => scan(true),
  };
}

/** Pick a source from env: APOSTILLE_LOG_DIR (default <repo>/log/.data), APOSTILLE_INDEXER_STATE, APOSTILLE_FEEDS_FILE. */
export function sourceFromEnv(env = process.env) {
  const root = path.resolve(path.dirname(new URL(import.meta.url).pathname), "../..");
  return filesSource({
    logDir: env.APOSTILLE_LOG_DIR || path.join(root, "log/.data"),
    indexerFile: env.APOSTILLE_INDEXER_STATE || path.join(root, "indexer/.data/state.json"),
    feedsFile: env.APOSTILLE_FEEDS_FILE || path.join(root, "api/v1/.data/feeds.json"),
  });
}
