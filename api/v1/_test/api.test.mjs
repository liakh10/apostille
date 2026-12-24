import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import * as sdk from "../../../sdk/dist/index.js";
import { handleV1, ENDPOINTS } from "../_core.js";
import { buildTree, treeRoot, treePath } from "../_source.js";
import { makeWorld, startApi, PROGRAM_ID, DOMAIN } from "./fixtures.mjs";

const openapi = JSON.parse(fs.readFileSync(new URL("../openapi.json", import.meta.url), "utf8"));
let w, api;
const call = async (path, query = {}, extra = {}) => {
  const r = await handleV1({ method: "GET", path, query, source: w.source, openapi, ...extra });
  return { status: r.status, headers: r.headers, body: r.body ? JSON.parse(r.body) : null };
};

before(async () => {
  w = await makeWorld();
  api = await startApi(w);
});
after(async () => {
  await api.close();
  w.cleanup();
});

test("the level tree equals the RFC 9162 recursive tree for every size", async () => {
  for (let n = 1; n <= 40; n++) {
    const leaves = Array.from({ length: n }, (_, i) => new Uint8Array(32).fill(i + 1));
    const levels = buildTree(leaves);
    assert.equal(sdk.toHex(treeRoot(levels)), sdk.toHex(await sdk.merkleRoot(leaves)), `root n=${n}`);
    for (let i = 0; i < n; i++) assert.deepEqual(treePath(levels, i).map(sdk.toHex), (await sdk.inclusionPath(i, leaves)).map(sdk.toHex), `path n=${n} i=${i}`);
  }
});

test("GET /v1/receipts/:id returns a bundle that verifies offline, by id and by leaf", async () => {
  for (const id of w.ids) {
    const r = await call(`/v1/receipts/${id}`);
    assert.equal(r.status, 200);
    const v = await sdk.verifyBundle(r.body);
    assert.equal(v.ok, true, JSON.stringify(v.checks));
    assert.equal(v.level, "included");
    assert.ok(v.checks.some((c) => c.name === "notary's signed head" && c.ok));
    const byLeaf = await call(`/v1/receipts/${r.body.leaf}`);
    assert.equal(byLeaf.body.id, id);
    // the caller's reveal proves the content
    const rv = await sdk.verifyBundle(r.body, { reveal: w.reveals[id] });
    assert.equal(rv.ok, true);
  }
  const first = (await call(`/v1/receipts/${w.ids[0]}`)).body;
  assert.equal(first.status, "witnessed");
  assert.equal(first.batch.cosigns.length, 3);
  assert.equal(first.program_id, PROGRAM_ID);
  assert.ok(first.published, "index 0 is published");
  assert.equal(first.provider, "anthropic");
  assert.match(first.headers?.["cache-control"] ?? "", /^$/);
  const pending = (await call(`/v1/receipts/${w.ids[6]}`)).body;
  assert.equal(pending.status, "promised");
  assert.equal(pending.batch.slot, null);
  assert.equal((await call(`/v1/receipts/nope`)).status, 404);
  const proof = await call(`/v1/proof/${w.ids[2]}`);
  assert.equal(proof.body.proof.index, 2);
  assert.equal(proof.body.proof.size, 5);
});

test("the Register lists newest first, pages with a cursor and filters", async () => {
  const p1 = await call("/v1/receipts", { limit: "3" });
  assert.equal(p1.body.items.length, 3);
  assert.equal(p1.body.items[0].batch.seq, "1");
  assert.equal(p1.body.items[0].proof, null);
  const p2 = await call("/v1/receipts", { limit: "100", before: p1.body.next });
  assert.equal(p1.body.items.length + p2.body.items.length, 8);
  const ids = new Set([...p1.body.items, ...p2.body.items].map((x) => x.id));
  assert.equal(ids.size, 8);
  const anth = await call("/v1/receipts", { provider: "anthropic", limit: "100" });
  assert.ok(anth.body.items.length >= 1 && anth.body.items.every((x) => x.provider === "anthropic"));
  const byTab = await call("/v1/receipts", { tab: w.tab, limit: "100" });
  assert.ok(byTab.body.items.every((x) => x.receipt.tab === w.tab));
  assert.equal((await call("/v1/receipts", { limit: "0" })).status, 400);
  assert.equal((await call("/v1/receipts", { limit: "101" })).status, 400);
});

test("stats, census, batches, notaries, witnesses, programs, tabs, status", async () => {
  const s = (await call("/v1/stats")).body;
  assert.equal(s.calls_logged, 8);
  assert.equal(s.calls_exempt, 1);
  assert.equal(s.calls_paid, 7);
  assert.equal(s.fidelity_lamports, 400000);
  assert.equal(s.verify_programs, 1);
  assert.equal(s.tabs_open, 1);
  assert.equal(s.last_batch.seq, "0");
  assert.equal(s.slot, 5000);
  const c = (await call("/v1/census", { window: "all" })).body;
  assert.equal(c.rows.reduce((a, r) => a + r.calls, 0), 8);
  assert.ok(c.rows.find((r) => r.model_reported === "claude-haiku-5-5-20261101"));
  assert.equal((await call("/v1/census", { window: "year" })).status, 400);
  const b = (await call("/v1/batches")).body.items;
  assert.deepEqual(b.map((x) => [x.seq, x.status]), [["1", "closed"], ["0", "witnessed"]]);
  assert.equal(b[1].root_matches_chain, true);
  const one = (await call(`/v1/batches/${w.notary.address}/0`)).body;
  assert.equal(one.leaves.length, 5);
  assert.equal((await call(`/v1/batches/${w.notary.address}/9`)).status, 404);
  assert.equal((await call("/v1/notaries")).body.items[0].status, "active");
  assert.equal((await call("/v1/witnesses")).body.items.length, 3);
  assert.equal((await call("/v1/programs")).body.items[0].calls, 2);
  const t = (await call(`/v1/tabs/${w.tab}`)).body;
  assert.equal(t.remaining_lamports, "850000");
  assert.deepEqual(t.reserves, { remaining: "850000", held: "250000", unreserved: "600000", free_slots: 1, meters: [{ notary_index: 0, reserved: "400000", charged: "150000", unspent: "250000", paid_calls: "3", exempt_calls: "1" }] });
  assert.equal(t.calls_logged, 5);
  assert.equal((await call(`/v1/tabs/xyz`)).status, 400);
  assert.equal((await call(`/v1/tabs/${w.owner.address}`)).status, 404);
  const st = (await call("/v1/status")).body;
  assert.deepEqual(st.components.map((x) => x.ok), [true, true, true, true]);
  assert.equal((await call("/v1/nowhere")).status, 404);
  assert.equal((await handleV1({ method: "DELETE", path: "/v1/stats", source: w.source })).status, 405);
});

test("a faulted notary's later batches read as faulted", async () => {
  const ix = JSON.parse(fs.readFileSync(w.indexerFile, "utf8"));
  ix.notaries[0].status = "faulted";
  ix.notaries[0].faulted_slot = 1;
  fs.writeFileSync(w.indexerFile, JSON.stringify(ix));
  w.source.rescan();
  assert.equal((await call(`/v1/receipts/${w.ids[0]}`)).body.status, "faulted");
  ix.notaries[0].status = "active";
  delete ix.notaries[0].faulted_slot;
  fs.writeFileSync(w.indexerFile, JSON.stringify(ix));
  w.source.rescan();
  assert.equal((await call(`/v1/receipts/${w.ids[0]}`)).body.status, "witnessed");
});

test("POST /v1/feeds: tab token required, checked against the tab's session key", async () => {
  const token = await sdk.makeTabToken({ programId: PROGRAM_ID, domain: DOMAIN, tab: w.tab, expiresSlot: 9999, sessionSecretKey: w.session.seed });
  const post = (headers, body) => handleV1({ method: "POST", path: "/v1/feeds", headers, body, source: w.source }).then((r) => ({ status: r.status, body: JSON.parse(r.body) }));
  assert.equal((await post({}, { name: "x" })).status, 401);
  assert.equal((await post({ "Apostille-Tab": "garbage" }, { name: "x" })).status, 401);
  const stranger = await sdk.makeTabToken({ programId: PROGRAM_ID, domain: DOMAIN, tab: w.tab, expiresSlot: 9999, sessionSecretKey: new Uint8Array(32).fill(99) });
  assert.equal((await post({ "apostille-tab": stranger }, { name: "x" })).body.error.message, "session key is not this tab's");
  const expired = await sdk.makeTabToken({ programId: PROGRAM_ID, domain: DOMAIN, tab: w.tab, expiresSlot: 10, sessionSecretKey: w.session.seed });
  assert.equal((await post({ "apostille-tab": expired }, { name: "x" })).status, 401);
  assert.equal((await post({ "apostille-tab": token }, { name: "" })).status, 400);
  assert.equal((await post({ "apostille-tab": token }, { name: "a<b" })).status, 400);
  assert.equal((await post({ "apostille-tab": token }, { name: "ok", url: "javascript:alert(1)" })).status, 400);
  const ok = await post({ "apostille-tab": token }, { name: "Sealed Agent", url: "https://example.org/agent" });
  assert.equal(ok.status, 200, JSON.stringify(ok.body));
  assert.equal(ok.body.owner, w.owner.address);
  await post({ "apostille-tab": token }, { name: "Sealed Agent 2" });
  const list = (await call("/v1/feeds")).body.items;
  assert.equal(list.length, 1, "one entry per tab (upsert)");
  assert.equal(list[0].name, "Sealed Agent 2");
  assert.equal(list[0].calls, 5);
  assert.ok(JSON.parse(fs.readFileSync(w.feedsFile, "utf8")).length === 1);
});

test("over HTTP: the SDK client fetches and verifies; CORS and bad JSON", async () => {
  const c = new sdk.ApostilleClient({ api: api.url });
  const v = await c.verify(w.ids[1]);
  assert.equal(v.ok, true);
  assert.equal((await c.stats()).calls_logged, 8);
  await assert.rejects(c.receipt("missing"), (e) => e.status === 404 && /no receipt/.test(e.message));
  const res = await fetch(`${api.url}/feeds`, { method: "POST", body: "{not json", headers: { "content-type": "application/json" } });
  assert.equal(res.status, 400);
  const opt = await fetch(`${api.url}/stats`, { method: "OPTIONS" });
  assert.equal(opt.status, 204);
  assert.equal(opt.headers.get("access-control-allow-origin"), "*");
  const big = await fetch(`${api.url}/feeds`, { method: "POST", body: "x".repeat(20000) });
  assert.equal(big.status, 413);
});

test("OpenAPI 3.1 documents every route and nothing else", async () => {
  assert.equal(openapi.openapi, "3.1.0");
  const documented = Object.entries(openapi.paths).flatMap(([p, ops]) => Object.keys(ops).map((m) => `${m.toUpperCase()} ${p}`)).sort();
  assert.deepEqual(documented, [...ENDPOINTS].sort());
  const r = await call("/v1/openapi.json");
  assert.equal(r.body.info.title, "Post-Quantum Apostille API");
  // every $ref resolves
  const refs = JSON.stringify(openapi).match(/#\/components\/schemas\/\w+/g);
  for (const x of refs) assert.ok(openapi.components.schemas[x.split("/").pop()], x);
  // a live ReceiptView has every required property of the schema
  const v = (await call(`/v1/receipts/${w.ids[0]}`)).body;
  for (const k of openapi.components.schemas.ReceiptView.required) assert.ok(k in v, k);
  for (const k of openapi.components.schemas.Receipt.required) assert.ok(k in v.receipt, k);
});

test("POST /v1/pq/verify: a right signature is true, a wrong one false, a malformed one 400; a receipt view without its signature does not verify", async () => {
  const w = await makeWorld();
  const api = await startApi(w);
  try {
    const v = await (await fetch(`${api.url}/receipts/${w.ids[0]}`)).json();
    const r = v.receipt;
    const message = sdk.toBase64(sdk.pqMessage({ programId: v.program_id, domain: v.domain, notary: r.notary, batchSeq: r.batch_seq, leafIndex: r.leaf_index, leaf: v.leaf, issueSlot: v.issue_slot }));
    const key = sdk.toBase64(sdk.fromHex(process.env.APOSTILLE_PQ_PUB));
    const post = async (b) => { const x = await fetch(`${api.url}/pq/verify`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(b) }); return { status: x.status, body: await x.json() }; };
    assert.equal((await post({ key, message, signature: v.pq_sig })).body.ok, true);
    const bad = sdk.fromBase64(v.pq_sig); bad[100] ^= 1;
    assert.equal((await post({ key, message, signature: sdk.toBase64(bad) })).body.ok, false);
    assert.equal((await post({ key, message, signature: "AAAA" })).status, 400);
    assert.equal((await sdk.verifyBundle(v)).ok, true);
    assert.equal((await sdk.verifyBundle({ ...v, pq_sig: null })).ok, false);
  } finally { await api.close(); w.cleanup(); }
});
