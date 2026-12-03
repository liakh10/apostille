#!/usr/bin/env node
// Writes the files agents read from the templates in docs-src/, with the addresses taken from config.js, so nothing published ever
// names a domain that is not ours:
//   docs-src/llms.txt.tpl   → /llms.txt
//   docs-src/SKILL.md.tpl   → /skill/apostille/SKILL.md and /skill/apostille.zip (a deterministic zip: fixed time, stored, no extras)
// Addresses:
//   {{SITE}}     https://<DOMAIN> from config.js; empty → the host Vercel serves the project on (VERCEL_PROJECT_PRODUCTION_URL, else
//                VERCEL_URL); neither (a local run) → the placeholder https://<site>
//   {{GATEWAY}}  API_BASE from config.js; empty → the placeholder https://<gateway>
//   {{API}}      API from config.js (the public /v1 origin); empty → {{SITE}}
// Runs in the Vercel build (vercel.json buildCommand) after site/build.mjs and before site/prune.mjs, which removes docs-src.
//   node docs-src/publish.mjs            write the three files
//   node docs-src/publish.mjs --check    exit 1 when a committed file differs from what a local run (no Vercel env) would write
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");
export const SITE_PLACEHOLDER = "https://<site>";
export const GATEWAY_PLACEHOLDER = "https://<gateway>";

/** Read `const NAME = "value"` from config.js text (the same rule site/build.mjs uses). */
export function configValue(text, name) {
  return (new RegExp(`const ${name}\\s*=\\s*["']([^"']*)["']`).exec(text) || [])[1] || "";
}

const bare = (s) => s.replace(/^https?:\/\//, "").replace(/\/+$/, "");

/** The addresses to publish, from config.js and the build environment. */
export function resolveAddresses(configText, env = {}) {
  const domain = bare(configValue(configText, "DOMAIN"));
  const vercel = bare(env.VERCEL_PROJECT_PRODUCTION_URL || env.VERCEL_URL || "");
  const host = domain || vercel;
  const site = host ? `https://${host}` : SITE_PLACEHOLDER;
  const gateway = configValue(configText, "API_BASE").replace(/\/+$/, "") || GATEWAY_PLACEHOLDER;
  const api = configValue(configText, "API").replace(/\/+$/, "") || site;
  return { site, gateway, api, hasDomain: !!domain, hasGateway: gateway !== GATEWAY_PLACEHOLDER, hasSite: site !== SITE_PLACEHOLDER };
}

export function render(tpl, a) {
  const notes = [];
  if (!a.hasGateway) notes.push("The gateway address is not public yet: `https://<gateway>` below stands for it.");
  if (!a.hasSite) notes.push("`https://<site>` stands for the address this site is served from.");
  const out = tpl
    .replaceAll("{{SITE}}", a.site)
    .replaceAll("{{GATEWAY}}", a.gateway)
    .replaceAll("{{API}}", a.api)
    .replaceAll("{{NOTE}}", notes.length ? `${notes.join(" ")}\n\n` : "")
    .replaceAll("{{GATEWAY_HINT}}", a.hasGateway ? "" : "; `https://<gateway>` stands for the gateway address, which is not public yet");
  const left = /\{\{[A-Z_]+\}\}/.exec(out);
  if (left) throw new Error(`template token ${left[0]} has no value`);
  return out;
}

// ---- a deterministic zip (method 0 = stored, fixed DOS time, unix attributes, no extra fields): same input, same bytes, on any machine
const CRC = (() => {
  const t = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    t[n] = c >>> 0;
  }
  return t;
})();
export function crc32(buf) {
  let c = 0xffffffff;
  for (const b of buf) c = CRC[(c ^ b) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}
const DOS_TIME = 0; // 00:00:00
const DOS_DATE = ((2026 - 1980) << 9) | (12 << 5) | 2; // 2026-12-02

/** entries: [{ name, data? }] in order; a name ending in "/" is a directory. */
export function zipStore(entries) {
  const locals = [];
  const central = [];
  let offset = 0;
  for (const e of entries) {
    const name = Buffer.from(e.name, "utf8");
    const dir = e.name.endsWith("/");
    const data = dir ? Buffer.alloc(0) : Buffer.from(e.data);
    const crc = crc32(data);
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(10, 4); // version needed
    local.writeUInt16LE(0x0800, 6); // UTF-8 names
    local.writeUInt16LE(0, 8); // stored
    local.writeUInt16LE(DOS_TIME, 10);
    local.writeUInt16LE(DOS_DATE, 12);
    local.writeUInt32LE(crc, 14);
    local.writeUInt32LE(data.length, 18);
    local.writeUInt32LE(data.length, 22);
    local.writeUInt16LE(name.length, 26);
    local.writeUInt16LE(0, 28);
    locals.push(local, name, data);
    const c = Buffer.alloc(46);
    c.writeUInt32LE(0x02014b50, 0);
    c.writeUInt16LE((3 << 8) | 20, 4); // made by: unix
    c.writeUInt16LE(10, 6);
    c.writeUInt16LE(0x0800, 8);
    c.writeUInt16LE(0, 10);
    c.writeUInt16LE(DOS_TIME, 12);
    c.writeUInt16LE(DOS_DATE, 14);
    c.writeUInt32LE(crc, 16);
    c.writeUInt32LE(data.length, 20);
    c.writeUInt32LE(data.length, 24);
    c.writeUInt16LE(name.length, 28);
    c.writeUInt32LE(((dir ? 0o40755 : 0o100644) << 16) >>> 0, 38); // external attributes: unix mode
    c.writeUInt32LE(offset, 42);
    central.push(c, name);
    offset += 30 + name.length + data.length;
  }
  const cd = Buffer.concat(central);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(entries.length, 8);
  end.writeUInt16LE(entries.length, 10);
  end.writeUInt32LE(cd.length, 12);
  end.writeUInt32LE(offset, 16);
  return Buffer.concat([...locals, cd, end]);
}

/** Everything this script publishes, as { path: Buffer }. */
export function outputs({ root = ROOT, env = {}, configText } = {}) {
  const cfg = configText ?? fs.readFileSync(path.join(root, "config.js"), "utf8");
  const a = resolveAddresses(cfg, env);
  const llms = render(fs.readFileSync(path.join(root, "docs-src/llms.txt.tpl"), "utf8"), a);
  const skill = render(fs.readFileSync(path.join(root, "docs-src/SKILL.md.tpl"), "utf8"), a);
  return {
    addresses: a,
    files: {
      "llms.txt": Buffer.from(llms),
      "skill/apostille/SKILL.md": Buffer.from(skill),
      "skill/apostille.zip": zipStore([{ name: "apostille/" }, { name: "apostille/SKILL.md", data: skill }]),
    },
  };
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const check = process.argv.includes("--check");
  // --check compares the committed files with a local run: the Vercel host is only known inside its build
  const { addresses, files } = outputs({ env: check ? {} : process.env });
  let stale = 0;
  for (const [p, buf] of Object.entries(files)) {
    const f = path.join(ROOT, p);
    if (check) {
      if (!fs.existsSync(f) || !fs.readFileSync(f).equals(buf)) {
        console.log(`stale: ${p} (run node docs-src/publish.mjs)`);
        stale++;
      }
    } else {
      fs.mkdirSync(path.dirname(f), { recursive: true });
      fs.writeFileSync(f, buf);
    }
  }
  console.log(`${check ? "checked" : "wrote"} llms.txt and the skill: site ${addresses.site}, gateway ${addresses.gateway}`);
  process.exit(stale ? 1 : 0);
}
