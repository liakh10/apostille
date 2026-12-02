#!/usr/bin/env node
// apostille: the command line for Apostille receipts.
//   apostille verify <id | bundle.json> [--salt <hex> --request <file> --response <file>] [--json]
//   apostille wrap [--gateway <url>] [--tab <token>] [--path] [--publish] -- <command> [args…]
//   apostille env  [--gateway <url>] [--tab <token>] [--path] [--publish]        print `export` lines for a shell
//   apostille tab session [--out <file>]                                         a new session key (file chmod 600; prints only the pubkey + hash)
//   apostille tab token --tab <address> --expires <slot> [--session <file>]       a tab token for the gateway
//   apostille tab show [<address>]                                               the tab's balance and usage
//   apostille receipt <id> · apostille stats · apostille census [--window day|week|all]
//   apostille mcp                                                                run the MCP server over stdio
// Env: APOSTILLE_API (default http://127.0.0.1:5892/v1), APOSTILLE_GATEWAY, APOSTILLE_TAB, APOSTILLE_PROGRAM_ID.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import * as sdk from "../sdk/dist/index.js";

const here = path.dirname(fileURLToPath(import.meta.url));
const out = (s) => process.stdout.write(s + "\n");
const die = (msg, code = 2) => {
  process.stderr.write(`apostille: ${msg}\n`);
  process.exit(code);
};

function parse(argv) {
  const flags = {};
  const pos = [];
  let rest = null;
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === "--") {
      rest = argv.slice(i + 1);
      break;
    }
    if (a.startsWith("--")) {
      const k = a.slice(2);
      const next = argv[i + 1];
      if (next === undefined || next.startsWith("--")) flags[k] = true;
      else flags[k] = argv[++i];
    } else pos.push(a);
  }
  return { flags, pos, rest };
}

const env = process.env;
const apiBase = (f) => f.api ?? env.APOSTILLE_API ?? "http://127.0.0.1:5892/v1";
const client = (f) => new sdk.ApostilleClient({ api: apiBase(f), programId: f["program-id"] ?? env.APOSTILLE_PROGRAM_ID });
const readJsonArg = (v) => (v === undefined ? undefined : fs.existsSync(v) ? JSON.parse(fs.readFileSync(v, "utf8")) : JSON.parse(v));

function wrapOpts(f) {
  const tab = f.tab ?? env.APOSTILLE_TAB;
  const gateway = f.gateway ?? env.APOSTILLE_GATEWAY;
  if (!gateway) die("set --gateway <url> or APOSTILLE_GATEWAY");
  return { gateway, tabToken: tab && tab !== true ? tab : undefined, mode: f.path ? "path" : "header", publish: !!f.publish };
}

async function readSession(file) {
  const raw = fs.readFileSync(file, "utf8").trim();
  let bytes;
  if (raw.startsWith("[")) bytes = Uint8Array.from(JSON.parse(raw));
  else if (/^[0-9a-fA-F]{64}$/.test(raw)) bytes = sdk.fromHex(raw);
  else die(`${file}: expected a JSON byte array (Solana keypair) or 64 hex chars`);
  if (bytes.length !== 32 && bytes.length !== 64) die(`${file}: a session key is 32 or 64 bytes`);
  return bytes;
}
const defaultSessionFile = () => path.join(env.APOSTILLE_CONFIG_DIR ?? path.join(os.homedir(), ".config", "apostille"), "session.json");

async function main() {
  const [cmd, ...argv] = process.argv.slice(2);
  const { flags: f, pos, rest } = parse(argv);
  switch (cmd) {
    case "verify": {
      const target = pos[0];
      if (!target) die("usage: apostille verify <id | bundle.json>");
      let bundle;
      if (fs.existsSync(target)) bundle = JSON.parse(fs.readFileSync(target, "utf8"));
      else {
        try {
          bundle = await client(f).receipt(target);
        } catch (e) {
          die(`${target}: ${e.message}`, 1);
        }
      }
      const reveal = f.salt ? { salt: f.salt, request: readJsonArg(f.request), response: readJsonArg(f.response) } : undefined;
      const v = await sdk.verifyBundle(bundle, { programId: f["program-id"] ?? env.APOSTILLE_PROGRAM_ID, reveal });
      if (f.json) out(JSON.stringify({ ...v, status: bundle.status ?? null, id: bundle.id ?? null }, null, 2));
      else {
        for (const c of v.checks) out(`${c.ok ? "ok  " : "FAIL"} ${c.name}${c.detail ? `  (${c.detail})` : ""}`);
        const s = v.summary;
        if (s) out(`\n${s.provider} ${s.model_requested} → ${s.model_reported} · ${s.tokens.in} in / ${s.tokens.out} out · after slot ${s.after_slot} · claimed grade ${v.claimed_grade}`);
        out(`${v.ok ? "VALID" : "INVALID"} · level ${v.level} · chain status ${bundle.status ?? "unknown"}`);
      }
      process.exit(v.ok ? 0 : 1);
    }
    case "wrap": {
      if (!rest || rest.length === 0) die("usage: apostille wrap [--gateway <url>] [--tab <token>] -- <command> [args…]");
      const extra = sdk.wrapEnv(wrapOpts(f));
      const child = spawn(rest[0], rest.slice(1), { stdio: "inherit", env: { ...process.env, ...extra } });
      child.on("exit", (code, sig) => process.exit(sig ? 1 : code ?? 0));
      child.on("error", (e) => die(`${rest[0]}: ${e.message}`, 127));
      return;
    }
    case "env":
      out(sdk.shellExports(sdk.wrapEnv(wrapOpts(f))));
      return;
    case "tab": {
      const sub = pos[0];
      if (sub === "session") {
        const file = f.out ?? defaultSessionFile();
        if (fs.existsSync(file) && !f.force) die(`${file} exists (use --force to replace it)`);
        const s = await sdk.newSessionKey();
        fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
        fs.writeFileSync(file, JSON.stringify(Array.from(sdk.concat(s.seed, sdk.decodeBase58(s.publicKey)))), { mode: 0o600 });
        fs.chmodSync(file, 0o600);
        out(JSON.stringify({ file, session_pubkey: s.publicKey, session_key_hash: await sdk.sessionKeyHash(s.publicKey) }, null, 2));
        return;
      }
      if (sub === "token") {
        if (!f.tab || !f.expires) die("usage: apostille tab token --tab <address> --expires <slot> [--session <file>] [--program-id <id>]");
        const programId = f["program-id"] ?? env.APOSTILLE_PROGRAM_ID;
        if (!programId) die("set --program-id or APOSTILLE_PROGRAM_ID (the token's audience)");
        const seed = await readSession(f.session ?? defaultSessionFile());
        out(await sdk.makeTabToken({ programId, tab: f.tab, expiresSlot: BigInt(f.expires), sessionSecretKey: seed }));
        return;
      }
      if (sub === "show") {
        let addr = pos[1];
        if (!addr && env.APOSTILLE_TAB) addr = sdk.parseTabToken(env.APOSTILLE_TAB).tab;
        if (!addr) die("usage: apostille tab show <address> (or set APOSTILLE_TAB)");
        out(JSON.stringify(await client(f).tab(addr), null, 2));
        return;
      }
      die("usage: apostille tab session | token | show");
    }
    case "receipt":
      if (!pos[0]) die("usage: apostille receipt <id>");
      out(JSON.stringify(await client(f).receipt(pos[0]), null, 2));
      return;
    case "stats":
      out(JSON.stringify(await client(f).stats(), null, 2));
      return;
    case "census":
      out(JSON.stringify(await client(f).census({ window: f.window ?? "day" }), null, 2));
      return;
    case "mcp":
      await import(path.join(here, "..", "mcp", "stdio.js"));
      return;
    case undefined:
    case "help":
    case "--help":
      out(fs.readFileSync(fileURLToPath(import.meta.url), "utf8").split("\n").filter((l) => l.startsWith("//")).slice(0, 13).map((l) => l.slice(3)).join("\n"));
      return;
    default:
      die(`unknown command ${cmd} (apostille help)`);
  }
}

main().catch((e) => die(e?.message ?? String(e), 1));
