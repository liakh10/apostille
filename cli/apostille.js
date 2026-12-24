#!/usr/bin/env node
// apostille: the command line for Apostille receipts.
//   apostille verify <id | bundle.json> [--salt <hex> --request <file> --response <file>] [--rpc <url>] [--json]
//   apostille wrap [--gateway <url>] [--tab <token>] [--path] [--publish] [--payer <file> --rpc <url>] -- <command> [args…]
//   apostille env  [--gateway <url>] [--tab <token>] [--path] [--publish]        print `export` lines for a shell
//   apostille tab session [--out <file>]                                         a new session key (file chmod 600; prints only the pubkey + hash)
//   apostille tab token --tab <address> --expires <slot> [--session <file>] [--domain <genesis hash>]   a tab token (TAB-2)
//   apostille tab reserve [--payer <keypair file> --rpc <url>]                    after open/top-up: the notary's signed reservation
//                                                                                  from the gateway, sent on chain (or printed for a wallet)
//   apostille tab show [<address>] [--rpc <url>]                                 the tab's balance, reservations per notary, usage
//   apostille notary <notary key> --rpc <url>                                    a notary's registered grade, status and fault seq
//   apostille tab open --owner <address> --id <n> --deposit <lamports> --cap <lamports> [--session <file>] [--min-grade A|B]
//                                                                                  prints the open_tab instruction (JSON) for your wallet to sign
//   apostille receipt <id> · apostille stats · apostille census [--window day|week|all]
//   apostille mcp                                                                run the MCP server over stdio
// Env: APOSTILLE_API (default http://127.0.0.1:5892/v1), APOSTILLE_GATEWAY, APOSTILLE_TAB, APOSTILLE_PROGRAM_ID, APOSTILLE_DOMAIN,
//      APOSTILLE_RPC, APOSTILLE_PAYER (a fee-payer keypair file: it only pays for `reserve`, never use a wallet that holds funds).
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
const client = (f) => new sdk.ApostilleClient({ api: apiBase(f), programId: f["program-id"] ?? env.APOSTILLE_PROGRAM_ID, domain: f.domain ?? env.APOSTILLE_DOMAIN, gateway: f.gateway ?? env.APOSTILLE_GATEWAY });
const readJsonArg = (v) => (v === undefined ? undefined : fs.existsSync(v) ? JSON.parse(fs.readFileSync(v, "utf8")) : JSON.parse(v));

/** What a reserve round needs: gateway, tab token, cluster domain; with --payer and --rpc it can also send. */
async function reserveOpts(f) {
  const gateway = f.gateway ?? env.APOSTILLE_GATEWAY;
  const tabToken = f.tab && f.tab !== true ? f.tab : env.APOSTILLE_TAB;
  const domain = f.domain ?? env.APOSTILLE_DOMAIN;
  const programId = f["program-id"] ?? env.APOSTILLE_PROGRAM_ID ?? sdk.PROGRAM_ID;
  const payerFile = f.payer ?? env.APOSTILLE_PAYER;
  const rpcUrl = f.rpc ?? env.APOSTILLE_RPC;
  const send = payerFile && payerFile !== true && rpcUrl ? sdk.payerSender({ rpc: sdk.httpRpc(rpcUrl), payerSecretKey: await readSession(payerFile) }) : null;
  return { gateway, tabToken, domain, programId, send };
}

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
      const rpcUrl = f.rpc ?? env.APOSTILLE_RPC;
      const v = rpcUrl
        ? await sdk.verifyOnChain(bundle, { rpc: sdk.httpRpc(rpcUrl), programId: f["program-id"] ?? env.APOSTILLE_PROGRAM_ID, domain: f.domain ?? env.APOSTILLE_DOMAIN, reveal, pqKey: f["pq-key"] })
        : await sdk.verifyBundle(bundle, { programId: f["program-id"] ?? env.APOSTILLE_PROGRAM_ID, domain: f.domain ?? env.APOSTILLE_DOMAIN, reveal, pqKey: f["pq-key"] });
      if (f.json) out(JSON.stringify({ ...v, status: bundle.status ?? null, id: bundle.id ?? null }, null, 2));
      else {
        for (const c of v.checks) out(`${c.ok ? "ok  " : "FAIL"} ${c.name}${c.detail ? `  (${c.detail})` : ""}`);
        const s = v.summary;
        if (s) out(`\n${s.provider} ${s.model_requested} → ${s.model_reported} · ${s.tokens.in} in / ${s.tokens.out} out · after slot ${s.after_slot} · claimed grade ${v.claimed_grade}`);
        if (v.chain) out(`chain: notary #${v.chain.notary_index} ${v.chain.notary_status}, registered grade ${v.chain.registered_grade}, batch ${v.chain.batch_on_chain ? `on chain at slot ${v.chain.posted_slot}, ${v.chain.cosigns} cosigns${v.chain.witnessed ? " (witnessed)" : ""}, cosigners' bonds ${Number(v.chain.signers_bond ?? 0) / 1e9} SOL` : "not in the ring"}`);
        out(`${v.ok ? "VALID" : "INVALID"} · level ${v.level} · chain status ${bundle.status ?? "unknown"}`);
      }
      process.exit(v.ok ? 0 : 1);
    }
    case "wrap": {
      if (!rest || rest.length === 0) die("usage: apostille wrap [--gateway <url>] [--tab <token>] -- <command> [args…]");
      const extra = sdk.wrapEnv(wrapOpts(f));
      // a fresh or topped-up tab: put the notary's reservation on chain first, so the child's first paid call is not a 402 tab_reserve
      const ro = await reserveOpts(f);
      if (ro.send && ro.tabToken && ro.domain) {
        try {
          const r = await sdk.ensureReserve(ro);
          if (r.sent) process.stderr.write(`apostille: reserved ${r.offer.added} lamports of the tab for notary ${r.offer.notary} (${r.signature})\n`);
        } catch (e) {
          process.stderr.write(`apostille: reserve not done (${e.message}); a paid call may answer 402 tab_reserve\n`);
        }
      }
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
        const domain = f.domain ?? env.APOSTILLE_DOMAIN;
        if (!programId || !domain) die("set --program-id/APOSTILLE_PROGRAM_ID and --domain/APOSTILLE_DOMAIN (the cluster genesis hash; mainnet " + sdk.MAINNET_DOMAIN + "): the token's audience");
        const seed = await readSession(f.session ?? defaultSessionFile());
        out(await sdk.makeTabToken({ programId, domain, tab: f.tab, expiresSlot: BigInt(f.expires), sessionSecretKey: seed }));
        return;
      }
      if (sub === "open") {
        for (const k of ["owner", "id", "deposit", "cap"]) if (!f[k]) die("usage: apostille tab open --owner <address> --id <n> --deposit <lamports> --cap <lamports> [--session <file>] [--min-grade A|B]");
        const raw = await readSession(f.session ?? defaultSessionFile());
        const pub = sdk.encodeBase58(await sdk.ed25519PublicKey(raw));
        const { tab, ix } = await sdk.openTabIx({ owner: f.owner, id: BigInt(f.id), depositLamports: BigInt(f.deposit), dailyCapLamports: BigInt(f.cap), sessionKeyHash: await sdk.sessionKeyHash(pub), minGrade: f["min-grade"] ?? "B", programId: f["program-id"] ?? env.APOSTILLE_PROGRAM_ID ?? sdk.PROGRAM_ID });
        out(JSON.stringify({ tab, session_pubkey: pub, instruction: { programId: ix.programId, keys: ix.keys, data_base64: sdk.toBase64(ix.data) }, note: "sign and send with your wallet; this CLI never holds a wallet key" }, null, 2));
        return;
      }
      if (sub === "reserve") {
        const ro = await reserveOpts(f);
        if (!ro.gateway || !ro.tabToken || !ro.domain) die("usage: apostille tab reserve --gateway <url> --tab <token> --domain <genesis hash> [--payer <keypair file> --rpc <url>]");
        if (ro.send) {
          const r = await sdk.ensureReserve(ro);
          out(JSON.stringify({ tab: r.offer.tab, notary: r.offer.notary, needed: r.needed, sent: r.sent, signature: r.signature ?? null, reserved: r.offer.reserved ?? null, added: r.offer.added ?? null, held: r.offer.held, free: r.offer.free }, null, 2));
          return;
        }
        // no payer: print the checked instructions for any wallet to send (any payer may submit a reserve)
        const offer = await sdk.fetchReserveOffer(ro);
        const ixs = await sdk.reserveInstructions(offer, { programId: ro.programId, domain: ro.domain, expectTab: sdk.parseTabToken(ro.tabToken).tab });
        out(JSON.stringify({ tab: offer.tab, notary: offer.notary, needed: offer.needed, reserved: offer.reserved ?? null, added: offer.added ?? null, held: offer.held, free: offer.free, instructions: ixs.map((i) => ({ programId: i.programId, keys: i.keys, data_base64: sdk.toBase64(i.data) })), note: offer.needed ? "send both instructions in one transaction, in this order; any payer may submit them" : "the notary holds enough: nothing to send" }, null, 2));
        return;
      }
      if (sub === "show") {
        let addr = pos[1];
        if (!addr && env.APOSTILLE_TAB) addr = sdk.parseTabToken(env.APOSTILLE_TAB).tab;
        if (!addr) die("usage: apostille tab show <address> [--rpc <url>] (or set APOSTILLE_TAB)");
        const rpcUrl = f.rpc ?? env.APOSTILLE_RPC;
        if (rpcUrl) {
          // straight from the Tab account: balance and what each notary holds reserved (A2-04/A2-16)
          const t = await sdk.readTab(sdk.httpRpc(rpcUrl), addr, f["program-id"] ?? env.APOSTILLE_PROGRAM_ID ?? sdk.PROGRAM_ID);
          if (!t) die(`${addr}: no Tab account of this program`, 1);
          out(JSON.stringify({ address: addr, owner: t.owner, id: t.id, deposit: t.deposit, settled: t.settled, daily_cap: t.daily_cap, min_grade: sdk.GRADES[t.min_grade] ?? t.min_grade, closing: BigInt(t.close_at) !== 0n, opened_slot: t.opened_slot, reserves: sdk.tabReserves(t) }, (k, v) => (typeof v === "bigint" ? v.toString() : v), 2));
          return;
        }
        out(JSON.stringify(await client(f).tab(addr), null, 2));
        return;
      }
      die("usage: apostille tab session | token | open | reserve | show");
    }
    case "notary": {
      const rpcUrl = f.rpc ?? env.APOSTILLE_RPC;
      if (!pos[0] || !rpcUrl) die("usage: apostille notary <notary key> --rpc <url>");
      const n = await sdk.readNotary(sdk.httpRpc(rpcUrl), pos[0], f["program-id"] ?? env.APOSTILLE_PROGRAM_ID ?? sdk.PROGRAM_ID);
      if (!n) die(`${pos[0]}: no Notary account of this program`, 1);
      const faulted = n.status === 3;
      out(JSON.stringify({ notary: pos[0], index: n.index, grade: n.grade_name, status: n.status_name, faulted, fault_seq: faulted ? n.fault_seq : null, next_seq: n.next_seq, activated_slot: n.activated_slot, retired_slot: n.retired_slot }, (k, v) => (typeof v === "bigint" ? v.toString() : v), 2));
      return;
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
      out(fs.readFileSync(fileURLToPath(import.meta.url), "utf8").split("\n").filter((l) => l.startsWith("//")).slice(0, 20).map((l) => l.slice(3)).join("\n"));
      return;
    default:
      die(`unknown command ${cmd} (apostille help)`);
  }
}

main().catch((e) => die(e?.message ?? String(e), 1));
