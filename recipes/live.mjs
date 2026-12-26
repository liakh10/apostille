#!/usr/bin/env node
// One LIVE run (not in `npm test`): node recipes/live.mjs --paid
// A local gateway (Grade B lab, real Anthropic upstream, the lab budget guard with this part's $2/day cap and the shared ledger), the
// Anthropic JS and Python recipes with the owner's key (read from ~/.config/anthropic/api_key into the child env, never printed), every
// receipt verified with the Apostille SDK up to the notary's signed head. Cheapest exact model only.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { execFile } from "node:child_process";
import { fileURLToPath } from "node:url";
import * as sdk from "../sdk/dist/index.js";
import { mockRpc } from "../gateway/test/lib/mocks.mjs";
import { startGateway, PROGRAM_ID, DOMAIN, waitFor } from "../gateway/test/lib/harness.mjs";
import { labBudget } from "../gateway/src/budget.mjs";

if (!process.argv.includes("--paid")) {
  console.log("this run reads the Anthropic key and makes paid calls: run it with --paid. Nothing was read or called");
  process.exit(0);
}
console.log("PAID RUN: at most $2 a day, the lab budget guard refuses a call that could pass it");
const root = path.dirname(fileURLToPath(import.meta.url));
const keyFile = path.join(os.homedir(), ".config/anthropic/api_key");
const key = (process.env.ANTHROPIC_API_KEY || fs.readFileSync(keyFile, "utf8")).trim();
const rpc = await mockRpc({ startSlot: 9000 });
const budget = labBudget({ ledger: path.resolve(root, "../../_x/flagship3/MODEL_LEDGER.tsv"), agent: "devx", usd: 2, purpose: "apostille devx live recipes" });
const g = await startGateway({ rpcUrls: [rpc.url], budget });
const client = new sdk.ApostilleClient({ api: "http://127.0.0.1:9/v1", gateway: g.url, programId: PROGRAM_ID, domain: DOMAIN });
const run = (cmd, args) =>
  new Promise((resolve) =>
    execFile(cmd, args, { cwd: root, timeout: 120_000, env: { PATH: process.env.PATH, HOME: process.env.HOME, ANTHROPIC_API_KEY: key, RECIPE_MODEL: "claude-haiku-5-5", ...sdk.wrapEnv({ gateway: g.url, providers: ["anthropic"] }) } }, (err, stdout, stderr) =>
      resolve({ code: err ? 1 : 0, stdout, stderr: stderr.replaceAll(key, "[key]") })));
const out = [];
try {
  for (const [cmd, file] of [[process.execPath, "js/anthropic-sdk.mjs"], [path.join(root, ".venv/bin/python"), "py/anthropic_sdk.py"]]) {
    const r = await run(cmd, [file]);
    if (r.code) throw new Error(`${file}: ${r.stderr.slice(-600)}`);
    const j = JSON.parse(r.stdout.trim().split("\n").pop());
    for (const id of [j.id, j.stream_id].filter(Boolean)) {
      const v = await sdk.verifyBundle(await client.fromGateway(id), { programId: PROGRAM_ID, domain: DOMAIN });
      if (!v.ok) throw new Error(`${file} ${id}: ${JSON.stringify(v.checks.filter((c) => !c.ok))}`);
      out.push({ recipe: file, id, level: v.level, model_reported: v.summary.model_reported, tokens: v.summary.tokens, text: j.text?.slice(0, 40) });
    }
  }
  rpc.setSlot(9000 + 400);
  await waitFor(async () => (await client.fromGateway(out[0].id)).batch, 10_000);
  for (const o of out) o.level_after_close = (await sdk.verifyBundle(await client.fromGateway(o.id), { programId: PROGRAM_ID, domain: DOMAIN })).level;
  console.log(JSON.stringify({ ok: out.every((o) => o.level_after_close === "included"), spent_today_usd: budget.spentToday(), calls: out }, null, 1));
} finally {
  await g.stop();
  await rpc.close();
}
