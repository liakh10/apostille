// The /v1 router (CONTRACT §9): pure (request in, response out), so tests run it without a server.
// Reads the log store + the indexer state through a source (./_source.js). Never scans accounts; never touches keys.
import * as sdk from "../../sdk/dist/index.js";
import { treePath } from "./_source.js";

export const API_VERSION = "1.0.0";
export const SLOTS_PER_DAY = 216_000;
const ZERO = "11111111111111111111111111111111";

const CORS = {
  "access-control-allow-origin": "*",
  "access-control-allow-methods": "GET, POST, OPTIONS",
  "access-control-allow-headers": "content-type, accept, apostille-tab",
  "access-control-max-age": "86400",
};
const cache = (s) => `public, max-age=0, s-maxage=${s}, stale-while-revalidate=${s * 6}`;
const IMMUTABLE = "public, max-age=60, s-maxage=86400";

export class HttpError extends Error {
  constructor(status, code, message) {
    super(message);
    this.status = status;
    this.code = code;
  }
}

function json(status, body, cacheControl = "no-store") {
  return {
    status,
    headers: { ...CORS, "content-type": "application/json; charset=utf-8", "cache-control": cacheControl, "x-apostille-api": API_VERSION },
    body: JSON.stringify(body, (_, v) => (typeof v === "bigint" ? v.toString() : v)),
  };
}

export const ENDPOINTS = [
  "GET /v1",
  "GET /v1/stats",
  "GET /v1/receipts",
  "GET /v1/receipts/{id}",
  "GET /v1/proof/{id}",
  "GET /v1/census",
  "GET /v1/batches",
  "GET /v1/batches/{notary}/{seq}",
  "GET /v1/notaries",
  "GET /v1/witnesses",
  "GET /v1/tabs/{address}",
  "GET /v1/programs",
  "GET /v1/feeds",
  "POST /v1/feeds",
  "POST /v1/pq/verify",
  "GET /v1/status",
  "GET /v1/openapi.json",
];

function intParam(q, name, def, min, max) {
  if (q[name] === undefined || q[name] === "") return def;
  const n = Number(q[name]);
  if (!Number.isInteger(n) || n < min || n > max) throw new HttpError(400, "bad_param", `${name} must be an integer in ${min}..${max}`);
  return n;
}

const hex = (b) => Buffer.from(b).toString("hex");
const notaryOf = (ix, pubkey) => (ix.notaries ?? []).find((n) => n.pubkey === pubkey) ?? null;

/** Receipt status from chain facts (CONTRACT §10). */
function statusOf(ix, batch, onchain) {
  const n = notaryOf(ix, batch.notary);
  if (n?.status === "faulted" && n.faulted_slot !== undefined && (!onchain || Number(onchain.slot) >= Number(n.faulted_slot))) return "faulted";
  if (!onchain) return "promised";
  const quorum = ix.config?.witness_quorum ?? 3;
  return (onchain.cosigns?.length ?? 0) >= quorum ? "witnessed" : "batched";
}

/** Build the ReceiptView (`apostille-bundle-1`) for one leaf of one batch. */
export function receiptView(src, batch, index, { withProof = true } = {}) {
  const ix = src.indexer();
  const bytes = batch.receipts[index];
  const r = sdk.decodeReceipt(new Uint8Array(bytes));
  const onchain = ix.batches?.[`${batch.notary}/${batch.seq}`] ?? null;
  const quorum = ix.config?.witness_quorum ?? 3;
  const flags = sdk.decodeFlags(r.flags);
  const head = batch.head ?? {};
  const published = batch.published?.[index] ?? null;
  return {
    format: sdk.BUNDLE_FORMAT,
    id: batch.ids?.[index] ?? hex(batch.leaves[index]),
    program_id: ix.program_id ?? null,
    domain: ix.domain ?? head.domain ?? null,
    grade: flags.grade,
    status: statusOf(ix, batch, onchain),
    provider: sdk.PROVIDERS[r.provider_id] ?? `provider#${r.provider_id}`,
    endpoint: ENDPOINT_NAMES[r.endpoint_id] ?? `endpoint#${r.endpoint_id}`,
    receipt: r,
    receipt_bytes: Buffer.from(bytes).toString("base64"),
    leaf: hex(batch.leaves[index]),
    promise_sig: batch.promises[index] ? hex(batch.promises[index]) : null,
    pq_alg: sdk.PQ_ALG,
    pq_sig: batch.pq?.(index)?.toString("base64") ?? null,
    issue_slot: batch.issue?.[index] ?? null,
    batch: {
      notary: batch.notary,
      seq: String(batch.seq),
      size: batch.leaves.length,
      root: hex(batch.root),
      first_after_slot: head.first_after_slot !== undefined ? String(head.first_after_slot) : undefined,
      last_after_slot: head.last_after_slot !== undefined ? String(head.last_after_slot) : undefined,
      head_sig: head.head_sig ?? undefined,
      slot: onchain?.slot ?? null,
      tx: onchain?.tx ?? null,
      cosigns: onchain?.cosigns ?? [],
      quorum,
    },
    proof: withProof ? { index, size: batch.leaves.length, path: treePath(batch.tree, index).map(hex) } : null,
    epoch: null,
    published,
  };
}

export const ENDPOINT_NAMES = { 1: "anthropic.messages", 2: "openai.chat.completions", 3: "openai.responses", 4: "google.generateContent" };

function rowMatches(v, q) {
  if (q.provider && v.provider !== q.provider) return false;
  if (q.model && v.receipt.model_reported !== q.model && v.receipt.model_requested !== q.model) return false;
  if (q.tab && v.receipt.tab !== q.tab) return false;
  if (q.notary && v.batch.notary !== q.notary) return false;
  return true;
}

function listReceipts(src, q) {
  const limit = intParam(q, "limit", 20, 1, 100);
  const items = [];
  let started = !q.before;
  let next = null;
  for (const { batch, index } of src.iterate()) {
    const id = batch.ids?.[index] ?? hex(batch.leaves[index]);
    if (!started) {
      if (id === q.before || hex(batch.leaves[index]) === q.before) started = true;
      continue;
    }
    const v = receiptView(src, batch, index, { withProof: false });
    if (!rowMatches(v, q)) continue;
    if (items.length === limit) {
      next = items[items.length - 1].id;
      break;
    }
    items.push(v);
  }
  return { items, next };
}

function currentSlot(src) {
  const ix = src.indexer();
  if (ix.slot) return Number(ix.slot);
  let max = 0;
  for (const b of src.batches()) for (const bytes of b.receipts) max = Math.max(max, Number(sdk.decodeReceipt(new Uint8Array(bytes)).after_slot));
  return max;
}

function census(src, q) {
  const window = q.window ?? "day";
  const span = { day: SLOTS_PER_DAY, week: SLOTS_PER_DAY * 7, all: Infinity }[window];
  if (span === undefined) throw new HttpError(400, "bad_param", "window is day, week or all");
  const now = currentSlot(src);
  const from = span === Infinity ? 0 : Math.max(0, now - span);
  const rows = new Map();
  for (const b of src.batches())
    for (const bytes of b.receipts) {
      const r = sdk.decodeReceipt(new Uint8Array(bytes));
      if (Number(r.after_slot) < from) continue;
      const provider = sdk.PROVIDERS[r.provider_id] ?? `provider#${r.provider_id}`;
      if (q.provider && provider !== q.provider) continue;
      const k = `${provider}\u0000${r.model_reported}`;
      const row = rows.get(k) ?? { provider, model_reported: r.model_reported, calls: 0, tokens_in: 0, tokens_out: 0 };
      row.calls++;
      row.tokens_in += r.usage_in;
      row.tokens_out += r.usage_out;
      rows.set(k, row);
    }
  return { window, from_slot: from, to_slot: now, rows: [...rows.values()].sort((a, b) => b.calls - a.calls || a.model_reported.localeCompare(b.model_reported)) };
}

function stats(src) {
  const ix = src.indexer();
  const c = ix.config ?? {};
  // log-side counts are the fallback before the indexer has seen anything
  let calls = 0, exempt = 0, tin = 0, tout = 0;
  for (const b of src.batches())
    for (const bytes of b.receipts) {
      const r = sdk.decodeReceipt(new Uint8Array(bytes));
      calls++;
      if (sdk.decodeFlags(r.flags).exempt) exempt++;
      tin += r.usage_in;
      tout += r.usage_out;
    }
  const onchain = Object.entries(ix.batches ?? {});
  const last = onchain.sort((a, b) => Number(b[1].slot) - Number(a[1].slot))[0];
  const tabs = Object.values(ix.tabs ?? {});
  return {
    calls_paid: Number(c.calls_paid ?? calls - exempt),
    calls_exempt: Number(c.calls_exempt ?? exempt),
    tokens_in: Number(c.tokens_in ?? tin),
    tokens_out: Number(c.tokens_out ?? tout),
    calls_logged: calls,
    batches: Number(c.batches ?? onchain.length),
    witnesses_active: (ix.witnesses ?? []).length,
    fidelity_lamports: Number(ix.pools?.fidelity ?? 0),
    verify_programs: Object.keys(ix.programs ?? {}).length,
    tabs_open: tabs.filter((t) => !t.closed).length,
    faults: Number(c.faults ?? (ix.notaries ?? []).filter((n) => n.status === "faulted").length),
    slot: currentSlot(src),
    last_batch: last ? { notary: last[0].split("/")[0], seq: last[0].split("/")[1], slot: last[1].slot, size: last[1].size, cosigns: last[1].cosigns?.length ?? 0 } : null,
  };
}

function batchView(src, b) {
  const ix = src.indexer();
  const onchain = ix.batches?.[`${b.notary}/${b.seq}`] ?? null;
  const quorum = ix.config?.witness_quorum ?? 3;
  return {
    notary: b.notary,
    seq: String(b.seq),
    size: b.leaves.length,
    root: hex(b.root),
    first_after_slot: b.head?.first_after_slot !== undefined ? String(b.head.first_after_slot) : null,
    last_after_slot: b.head?.last_after_slot !== undefined ? String(b.head.last_after_slot) : null,
    head_sig: b.head?.head_sig ?? null,
    slot: onchain?.slot ?? null,
    tx: onchain?.tx ?? null,
    cosigns: onchain?.cosigns ?? [],
    quorum,
    status: !onchain ? "closed" : (onchain.cosigns?.length ?? 0) >= quorum ? "witnessed" : "posted",
    root_matches_chain: onchain?.root ? onchain.root === hex(b.root) : null,
  };
}

// ---- SLH-DSA for browsers, which have none: { key, message, signature } (base64, public values) -> { ok }. The page builds the
// message itself from the receipt and pins the key, so this answers only "does this signature match". `ok` is null when this server
// has no SLH-DSA either, and a page then shows the receipt as not verified.
async function pqCheck(b) {
  let k, m, s;
  try {
    k = sdk.pqKeyBytes(sdk.fromBase64(String(b?.key ?? "")));
    m = sdk.fromBase64(String(b?.message ?? ""));
    s = sdk.pqSigBytes(String(b?.signature ?? ""));
    if (m.length > 512) throw new Error("message too long");
  } catch (e) {
    throw new HttpError(400, "bad_request", `key, message and signature as base64: ${e.message}`);
  }
  try {
    return { alg: sdk.PQ_ALG, ok: await sdk.nodePqVerify(k, m, s) };
  } catch {
    return { alg: sdk.PQ_ALG, ok: null, detail: "no SLH-DSA on this server" };
  }
}

// ---- feeds (register_feed): an agent or app lists itself on the sealed-agents wall, proven by its tab token
const FEED_NAME_MAX = 48;
const FEED_URL_MAX = 200;
async function registerFeed(src, body, headers) {
  const token = headers["apostille-tab"] ?? body?.tab_token;
  if (!token) throw new HttpError(401, "tab_token_required", "send your tab token in the Apostille-Tab header");
  const ix = src.indexer();
  if (!ix.program_id || !ix.domain) throw new HttpError(503, "no_program", "the indexer has not reported the program id and cluster domain yet");
  const t = await sdk.verifyTabToken(String(token), { programId: ix.program_id, domain: ix.domain, ...(ix.slot ? { currentSlot: ix.slot } : {}) });
  if (!t.ok) throw new HttpError(401, "bad_tab_token", `tab token: ${t.reason}`);
  const tab = ix.tabs?.[t.tab];
  if (!tab || tab.closed) throw new HttpError(404, "unknown_tab", "no open tab with this address");
  if (tab.session_key_hash && (await sdk.sessionKeyHash(t.sessionPublicKey)) !== tab.session_key_hash) throw new HttpError(401, "bad_tab_token", "session key is not this tab's");
  const name = String(body?.name ?? "").trim();
  const url = String(body?.url ?? "").trim();
  if (!name || name.length > FEED_NAME_MAX || /[\u0000-\u001f<>]/.test(name)) throw new HttpError(400, "bad_name", `name: 1..${FEED_NAME_MAX} plain characters`);
  if (url) {
    let u;
    try {
      u = new URL(url);
    } catch {
      throw new HttpError(400, "bad_url", "url must be an absolute https URL");
    }
    if (url.length > FEED_URL_MAX || !(u.protocol === "https:" || (u.protocol === "http:" && /^(127\.0\.0\.1|localhost)$/.test(u.hostname)))) throw new HttpError(400, "bad_url", "url must be https");
  }
  return src.addFeed({ tab: t.tab, name, url: url || null, owner: tab.owner ?? null, slot: ix.slot ?? null });
}

function feedsView(src, q) {
  const limit = intParam(q, "limit", 50, 1, 200);
  const counts = new Map();
  for (const b of src.batches())
    for (const bytes of b.receipts) {
      const r = sdk.decodeReceipt(new Uint8Array(bytes));
      if (r.tab !== ZERO) counts.set(r.tab, (counts.get(r.tab) ?? 0) + 1);
    }
  return { items: src.feeds().slice(0, limit).map((f) => ({ ...f, calls: counts.get(f.tab) ?? 0 })) };
}

/**
 * @param {{ method: string, path: string, query?: object, headers?: object, body?: any, source: object, openapi?: object }} req
 */
export async function handleV1(req) {
  const src = req.source;
  if (req.method === "OPTIONS") return { status: 204, headers: CORS, body: "" };
  const parts = req.path.replace(/^\/+|\/+$/g, "").replace(/^v1\/?/, "").split("/").filter(Boolean).map(decodeURIComponent);
  const q = req.query ?? {};
  const headers = Object.fromEntries(Object.entries(req.headers ?? {}).map(([k, v]) => [k.toLowerCase(), Array.isArray(v) ? v[0] : v]));
  try {
    if (req.method === "POST") {
      if (parts.length === 1 && parts[0] === "feeds") return json(200, await registerFeed(src, req.body, headers));
      if (parts.length === 2 && parts[0] === "pq" && parts[1] === "verify") return json(200, await pqCheck(req.body));
      throw new HttpError(405, "method_not_allowed", "only POST /v1/feeds accepts writes");
    }
    if (req.method !== "GET" && req.method !== "HEAD") throw new HttpError(405, "method_not_allowed", "GET or POST /v1/feeds");
    const [a, b, c] = parts;
    if (!a) return json(200, { name: "Apostille API", version: API_VERSION, program_id: src.indexer().program_id ?? null, domain: src.indexer().domain ?? null, endpoints: ENDPOINTS }, cache(300));
    if (a === "openapi.json" && !b) return json(200, req.openapi ?? {}, cache(3600));
    if (a === "stats" && !b) return json(200, stats(src), cache(5));
    if (a === "census" && !b) return json(200, census(src, q), cache(60));
    if (a === "receipts" && !b) return json(200, listReceipts(src, q), cache(3));
    if ((a === "receipts" || a === "proof") && b && !c) {
      const hit = src.lookup(b);
      if (!hit) throw new HttpError(404, "not_found", "no receipt with this id or leaf (it may still be in flight: retry after the call ends)");
      const v = receiptView(src, hit.batch, hit.index);
      const final = v.status === "witnessed" || v.status === "faulted";
      if (a === "proof") return json(200, { id: v.id, leaf: v.leaf, batch: v.batch, proof: v.proof, epoch: v.epoch, status: v.status }, final ? IMMUTABLE : cache(5));
      return json(200, v, final ? IMMUTABLE : cache(5));
    }
    if (a === "batches" && !b) {
      const limit = intParam(q, "limit", 20, 1, 100);
      let all = src.batches().filter((x) => !q.notary || x.notary === q.notary);
      all.sort((x, y) => Number(BigInt(y.seq) - BigInt(x.seq)));
      return json(200, { items: all.slice(0, limit).map((x) => batchView(src, x)) }, cache(5));
    }
    if (a === "batches" && b && c) {
      const bt = src.batch(b, c);
      if (!bt) throw new HttpError(404, "not_found", "no such batch in the log");
      return json(200, { ...batchView(src, bt), leaves: bt.leaves.map(hex) }, cache(10));
    }
    if (a === "notaries" && !b) return json(200, { items: src.indexer().notaries ?? [] }, cache(30));
    if (a === "witnesses" && !b) return json(200, { items: src.indexer().witnesses ?? [] }, cache(30));
    if (a === "programs" && !b) return json(200, { items: Object.entries(src.indexer().programs ?? {}).map(([program_id, v]) => ({ program_id, ...v })) }, cache(30));
    if (a === "tabs" && b && !c) {
      if (!sdk.isAddress(b)) throw new HttpError(400, "bad_param", "a tab address is base58, 32 bytes");
      const t = src.indexer().tabs?.[b];
      if (!t) throw new HttpError(404, "not_found", "no tab with this address");
      let calls = 0, tin = 0, tout = 0;
      for (const bt of src.batches())
        for (const bytes of bt.receipts) {
          const r = sdk.decodeReceipt(new Uint8Array(bytes));
          if (r.tab === b) {
            calls++;
            tin += r.usage_in;
            tout += r.usage_out;
          }
        }
      const remaining = t.deposit !== undefined && t.settled !== undefined ? String(BigInt(t.deposit) - BigInt(t.settled)) : null;
      // per-notary reservations of the deposit (A2-04/A2-16) when the indexer carries the tab's meters
      let reserves = null;
      if (Array.isArray(t.meters) && t.deposit !== undefined && t.settled !== undefined) {
        try {
          reserves = sdk.tabReserves(t);
        } catch {
          reserves = null;
        }
      }
      return json(200, { address: b, ...t, remaining_lamports: remaining, reserves, calls_logged: calls, tokens_in: tin, tokens_out: tout }, "no-store");
    }
    if (a === "feeds" && !b) return json(200, feedsView(src, q), cache(30));
    if (a === "status" && !b) {
      const ix = src.indexer();
      const n = src.batches().length;
      return json(200, {
        components: [
          { id: "log", ok: true, detail: `${n} closed batches in the log store` },
          { id: "indexer", ok: !!ix.slot, detail: ix.slot ? `at slot ${ix.slot}` : "no indexer state yet" },
          { id: "notaries", ok: (ix.notaries ?? []).some((x) => x.status === "active"), detail: `${(ix.notaries ?? []).filter((x) => x.status === "active").length} active` },
          { id: "witnesses", ok: (ix.witnesses ?? []).length >= (ix.config?.witness_quorum ?? 3), detail: `${(ix.witnesses ?? []).length} registered` },
        ],
      }, cache(10));
    }
    throw new HttpError(404, "not_found", `no route ${req.method} /v1/${parts.join("/")}`);
  } catch (e) {
    if (e instanceof HttpError) return json(e.status, { error: { code: e.code, message: e.message } });
    return json(500, { error: { code: "internal", message: "internal error" } });
  }
}
