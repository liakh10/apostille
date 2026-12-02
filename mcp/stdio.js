#!/usr/bin/env node
// Apostille MCP server over stdio (newline-delimited JSON-RPC).
//   APOSTILLE_API=https://<site>/v1 node mcp/stdio.js      reads a deployed /v1
//   (no APOSTILLE_API)                                      reads the local log + indexer files (see api/v1/_source.js)
// For seal_call: APOSTILLE_GATEWAY=<gateway origin>, APOSTILLE_TAB=<tab token>, and your own ANTHROPIC_API_KEY / OPENAI_API_KEY / …
import readline from "node:readline";
import { handlePayload, httpBackend, localBackend, configFromEnv } from "./core.js";

const config = configFromEnv(process.env);
const backend = process.env.APOSTILLE_API
  ? httpBackend(process.env.APOSTILLE_API, config)
  : await localBackend((await import("../api/v1/_source.js")).sourceFromEnv(process.env), config);

const write = (obj) => process.stdout.write(JSON.stringify(obj) + "\n");
const rl = readline.createInterface({ input: process.stdin, crlfDelay: Infinity });
let pending = 0;
let closing = false;
rl.on("line", async (line) => {
  if (!line.trim()) return;
  let msg;
  try {
    msg = JSON.parse(line);
  } catch {
    write({ jsonrpc: "2.0", id: null, error: { code: -32700, message: "parse error" } });
    return;
  }
  pending++;
  try {
    const out = await handlePayload(msg, backend);
    if (out) write(out);
  } finally {
    pending--;
    if (closing && pending === 0) process.exit(0);
  }
});
rl.on("close", () => {
  closing = true;
  if (pending === 0) process.exit(0);
});
