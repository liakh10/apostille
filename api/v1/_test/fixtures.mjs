// A local world for /v1, MCP and CLI tests: a notary that issues real signed receipts into the gateway's log layout
// (log/.data/<notary>/<seq>/…) plus an indexer state file. Pure local files; no chain, no keys outside the temp dir.
import { testPq } from "../../../gateway/test/lib/pq.mjs";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import http from "node:http";
import * as sdk from "../../../sdk/dist/index.js";
import { filesSource } from "../_source.js";
import { serveV1 } from "../_http.js";
const pq = await testPq();

export const PROGRAM_ID = sdk.encodeBase58(new Uint8Array(32).fill(0xa9));
export const DOMAIN = sdk.encodeBase58(new Uint8Array(32).fill(0xd0));
const MODELS = [
  [1, 1, "claude-haiku-5-5", "claude-haiku-5-5-20261101"],
  [2, 2, "gpt-6-mini", "gpt-6-mini-2026-10-01"],
  [3, 4, "gemini-3-flash", "gemini-3-flash-002"],
  [5, 2, "x-ai/grok-4.3", "x-ai/grok-4.3"],
];

export async function keypair(byte) {
  const seed = new Uint8Array(32).fill(byte);
  const pub = await sdk.ed25519PublicKey(seed);
  return { seed, pub, address: sdk.encodeBase58(pub) };
}

export async function makeWorld({ batches = [5, 3], onchain = [true, false], cosigns = 3 } = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "apostille-devx-"));
  const logDir = path.join(dir, "log");
  const notary = await keypair(21);
  const session = await keypair(22);
  const owner = await keypair(23);
  const tab = (await keypair(24)).address;
  const witnesses = [await keypair(31), await keypair(32), await keypair(33)];
  const ids = [];
  const reveals = {};
  const ix = {
    slot: 5000,
    program_id: PROGRAM_ID,
    domain: DOMAIN,
    config: { witness_quorum: 3, faults: 0 },
    pools: { ops: 1000, witness_pool: 300, fidelity: 400000, treasury: 200 },
    batches: {},
    notaries: [{ pubkey: notary.address, grade: "B", status: "active", measurement: null, next_seq: batches.length }],
    witnesses: witnesses.map((w, i) => ({ pubkey: w.address, owner: w.address, earned: 10 * i, last_cosigned_seq: 0, cosigns: 1 })),
    tabs: { [tab]: { owner: owner.address, id: 0, mint: "SOL", deposit: "1000000", settled: "150000", daily_cap: "500000", exempt_until_slot: "0", session_key_hash: await sdk.sessionKeyHash(session.address), closed: false,
      meters: [{ notary: 1, paid: "3", exempt: "1", tokens_in: "0", tokens_out: "0", reserved: "400000", charged: "150000" }, { notary: 0, paid: "0", exempt: "0", tokens_in: "0", tokens_out: "0", reserved: "0", charged: "0" }] } },
    programs: { [sdk.encodeBase58(new Uint8Array(32).fill(0x77))]: { calls: 2, first_slot: 4000, last_slot: 4100 } },
    feeds: [],
  };
  for (let s = 0; s < batches.length; s++) {
    const n = batches[s];
    const receipts = [], leaves = [], promises = [], bid = [], published = [];
    const firstAfter = 1000 + s * 150, lastAfter = firstAfter + n - 1;
    for (let i = 0; i < n; i++) {
      const [pid, eid, req, rep] = MODELS[(s + i) % MODELS.length];
      const salt = sdk.toHex(new Uint8Array(32).fill(s * 16 + i + 1));
      const request = { v: 1, provider: sdk.PROVIDERS[pid], model: req, body: { messages: [{ role: "user", content: `question ${s}.${i}` }] } };
      const response = { v: 1, status: 200, body: { text: `answer ${s}.${i}` } };
      const r = {
        version: 1, notary: notary.address, batch_seq: String(s), leaf_index: i, provider_id: pid, endpoint_id: eid,
        model_requested: req, model_reported: rep,
        request_commit: await sdk.requestCommit(salt, request), response_commit: await sdk.responseCommit(salt, response),
        usage_in: 10 + i, usage_out: 20 + i, provider_request_id_hash: "33".repeat(32), tls_spki_hash: "44".repeat(32),
        after_blockhash: "55".repeat(32), after_slot: String(firstAfter + i), t_start_ms: "0", t_end_ms: "0",
        tab: i % 2 === 0 ? tab : "11111111111111111111111111111111",
        flags: sdk.encodeFlags({ salted: true, grade: "B", published: i === 0, exempt: i === 3 }),
      };
      const bytes = sdk.encodeReceipt(r);
      const leaf = await sdk.leafOf(bytes);
      receipts.push(bytes);
      leaves.push(leaf);
      promises.push(await sdk.ed25519Sign(notary.seed, sdk.promiseMessage(PROGRAM_ID, DOMAIN, notary.address, s, i, leaf, firstAfter + i + 1)));
      const id = sdk.encodeBase58(new Uint8Array(16).fill(s * 16 + i + 1));
      bid.push(id);
      ids.push(id);
      reveals[id] = { salt, request, response };
      if (i === 0) published.push(JSON.stringify({ index: i, salt, request, response }));
    }
    const root = await sdk.merkleRoot(leaves);
    const headSig = await sdk.ed25519Sign(notary.seed, sdk.headMessage(PROGRAM_ID, DOMAIN, notary.address, s, n, root, firstAfter, lastAfter));
    const bd = path.join(logDir, notary.address, String(s));
    fs.mkdirSync(bd, { recursive: true });
    fs.writeFileSync(path.join(bd, "leaves.bin"), Buffer.concat(leaves.map((l) => Buffer.from(l))));
    fs.writeFileSync(path.join(bd, "receipts.bin"), Buffer.concat(receipts.flatMap((b) => { const l = Buffer.alloc(2); l.writeUInt16LE(b.length); return [l, Buffer.from(b)]; })));
    fs.writeFileSync(path.join(bd, "promises.bin"), Buffer.concat(promises.map((p) => Buffer.from(p))));
    fs.writeFileSync(path.join(bd, "issue.bin"), Buffer.concat(Array.from({ length: n }, (_, i) => { const b = Buffer.alloc(8); b.writeBigUInt64LE(BigInt(firstAfter + i + 1)); return b; })));
    fs.writeFileSync(path.join(bd, "ids.bin"), Buffer.concat(bid.map((x) => Buffer.from(sdk.decodeBase58(x)))));
    fs.mkdirSync(path.join(bd, "pq"), { recursive: true });
    for (let i = 0; i < n; i++) fs.writeFileSync(path.join(bd, "pq", `${i}.sig`), await pq.sign(Buffer.from(sdk.promiseMessage(PROGRAM_ID, DOMAIN, notary.address, s, i, leaves[i], firstAfter + i + 1))));
    if (published.length) fs.writeFileSync(path.join(bd, "published.jsonl"), published.join("\n") + "\n");
    fs.writeFileSync(path.join(bd, "head.json"), JSON.stringify({ v: 1, notary: notary.address, seq: String(s), size: n, root: sdk.toHex(root), first_after_slot: String(firstAfter), last_after_slot: String(lastAfter), head_sig: sdk.toHex(headSig) }));
    if (onchain[s]) ix.batches[`${notary.address}/${s}`] = { slot: lastAfter + 150, tx: "5".repeat(88), root: sdk.toHex(root), size: n, first_after_slot: firstAfter, last_after_slot: lastAfter, cosigns: witnesses.slice(0, cosigns).map((w, k) => ({ witness: w.address, slot: lastAfter + 160 + k })) };
  }
  const indexerFile = path.join(dir, "state.json");
  fs.writeFileSync(indexerFile, JSON.stringify(ix));
  const feedsFile = path.join(dir, "feeds.json");
  const source = filesSource({ logDir, indexerFile, feedsFile });
  return { dir, logDir, indexerFile, feedsFile, source, notary, session, owner, tab, witnesses, ids, reveals, ix, cleanup: () => fs.rmSync(dir, { recursive: true, force: true }) };
}

/** Start the /v1 server on a random port over a world's source. */
export async function startApi(world) {
  const server = http.createServer((req, res) => (req.url.startsWith("/v1") ? serveV1(req, res, world.source) : ((res.statusCode = 404), res.end())));
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  const url = `http://127.0.0.1:${server.address().port}/v1`;
  return { url, close: () => new Promise((r) => server.close(r)) };
}
