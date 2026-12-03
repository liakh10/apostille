// llms.txt and the Claude skill are written by docs-src/publish.mjs from templates and config.js. Nothing published may name a
// domain that is not ours: while DOMAIN in config.js is empty, no devx file that reaches the site mentions apostille.ai.
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { outputs, resolveAddresses, render, zipStore, crc32, configValue, SITE_PLACEHOLDER, GATEWAY_PLACEHOLDER } from "../../docs-src/publish.mjs";

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), "../..");
const read = (p) => fs.readFileSync(path.join(ROOT, p), "utf8");
const config = read("config.js");
const md = read("skill/apostille/SKILL.md");
const llms = read("llms.txt");
const FOREIGN = /apostille\.ai/i;
const withConfig = (o) => Object.entries(o).reduce((t, [k, v]) => t.replace(new RegExp(`const ${k} = "[^"]*"`), `const ${k} = "${v}"`), config);

test("SKILL.md has valid front matter (name, description within limits)", () => {
  const m = /^---\nname: ([a-z0-9-]+)\ndescription: (.+)\n---\n/.exec(md);
  assert.ok(m, "front matter");
  assert.equal(m[1], "apostille");
  assert.ok(m[2].length > 50 && m[2].length <= 1024, `description ${m[2].length} chars`);
});

test("the committed llms.txt, SKILL.md and zip are what the generator writes; the zip is deterministic and unzip reads it", () => {
  const { files } = outputs({ root: ROOT, env: {} });
  for (const [p, buf] of Object.entries(files)) assert.ok(fs.readFileSync(path.join(ROOT, p)).equals(buf), `${p} is stale: run node docs-src/publish.mjs`);
  assert.ok(outputs({ root: ROOT, env: {} }).files["skill/apostille.zip"].equals(files["skill/apostille.zip"]), "same input, same bytes");
  const zip = path.join(ROOT, "skill/apostille.zip");
  assert.equal(execFileSync("unzip", ["-p", zip, "apostille/SKILL.md"]).toString(), md);
  assert.match(execFileSync("unzip", ["-tq", zip]).toString(), /No errors detected/);
  const listing = execFileSync("unzip", ["-Z1", zip]).toString().trim().split("\n");
  assert.deepEqual(listing, ["apostille/", "apostille/SKILL.md"]);
  assert.equal(crc32(Buffer.from("123456789")), 0xcbf43926);
  const z = zipStore([{ name: "a.txt", data: "hello" }]);
  assert.equal(z.readUInt32LE(0), 0x04034b50);
  assert.equal(z.readUInt16LE(10), 0, "fixed time");
});

test("addresses come from config.js: DOMAIN empty → the Vercel host for the site, a placeholder for the gateway; set → used", () => {
  assert.equal(configValue(config, "DOMAIN"), configValue(config, "DOMAIN").trim());
  const empty = withConfig({ DOMAIN: "", API_BASE: "", API: "" });
  assert.deepEqual(resolveAddresses(empty, {}), { site: SITE_PLACEHOLDER, gateway: GATEWAY_PLACEHOLDER, api: SITE_PLACEHOLDER, hasDomain: false, hasGateway: false, hasSite: false });
  const onVercel = resolveAddresses(empty, { VERCEL_PROJECT_PRODUCTION_URL: "apostille-sol.vercel.app", VERCEL_URL: "apostille-sol-abc123.vercel.app" });
  assert.deepEqual([onVercel.site, onVercel.gateway, onVercel.api], ["https://apostille-sol.vercel.app", "https://<gateway>", "https://apostille-sol.vercel.app"]);
  assert.equal(resolveAddresses(empty, { VERCEL_URL: "preview-1.vercel.app" }).site, "https://preview-1.vercel.app");
  const set = resolveAddresses(withConfig({ DOMAIN: "https://example.org/", API_BASE: "https://api.example.org/", API: "https://data.example.org" }), { VERCEL_PROJECT_PRODUCTION_URL: "apostille-sol.vercel.app" });
  assert.deepEqual([set.site, set.gateway, set.api, set.hasDomain, set.hasGateway], ["https://example.org", "https://api.example.org", "https://data.example.org", true, true]);
  assert.throws(() => render("x {{UNKNOWN}}", set), /no value/);
});

test("the Vercel build's output while DOMAIN is empty: the site's own host, a gateway placeholder, and no apostille.ai anywhere", () => {
  const { files } = outputs({ root: ROOT, env: { VERCEL: "1", VERCEL_PROJECT_PRODUCTION_URL: "apostille-sol.vercel.app" }, configText: withConfig({ DOMAIN: "", API_BASE: "", API: "" }) });
  const l = files["llms.txt"].toString();
  const s = files["skill/apostille/SKILL.md"].toString();
  for (const [name, text] of [["llms.txt", l], ["SKILL.md", s], ["apostille.zip", files["skill/apostille.zip"].toString("latin1")]]) {
    assert.ok(!FOREIGN.test(text), `${name} names apostille.ai`);
    assert.ok(!text.includes("{{"), `${name}: an unfilled token`);
    assert.ok(!text.includes("<site>"), `${name}: the site placeholder on a Vercel build`);
  }
  assert.match(l, /Receipt page: https:\/\/apostille-sol\.vercel\.app\/r\/<id>/);
  assert.match(l, /ANTHROPIC_BASE_URL=https:\/\/<gateway>\/anthropic/);
  assert.match(l, /The gateway address is not public yet/);
  assert.match(l, /\[Claude skill\]\(https:\/\/apostille-sol\.vercel\.app\/skill\/apostille\.zip\)/);
  assert.match(s, /`https:\/\/apostille-sol\.vercel\.app\/r\/<id>`/);
  assert.match(s, /--gateway https:\/\/<gateway> /);
  // with a domain and a gateway set, both are used and the placeholder notes disappear
  const live = outputs({ root: ROOT, env: {}, configText: withConfig({ DOMAIN: "example.org", API_BASE: "https://api.example.org" }) }).files;
  assert.match(live["llms.txt"].toString(), /ANTHROPIC_BASE_URL=https:\/\/api\.example\.org\/anthropic/);
  assert.ok(!/<gateway>|<site>|not public yet/.test(live["llms.txt"].toString() + live["skill/apostille/SKILL.md"].toString()));
});

test("while DOMAIN is empty, no devx file that is published or copied by users names apostille.ai", { skip: configValue(config, "DOMAIN") ? "DOMAIN is set in config.js" : false }, () => {
  // what reaches the deployment from the devx part (see .vercelignore and site/prune.mjs) plus the sources users copy from
  const roots = ["llms.txt", "skill", "docs-src", "sdk/dist", "sdk/src", "mcp", "api/v1", "api/mcp.mjs", "cli", "recipes", "examples/README.md"];
  const skip = /(^|\/)(node_modules|\.venv|target|\.data|__pycache__)(\/|$)/;
  const hits = [];
  const walk = (p) => {
    const f = path.join(ROOT, p);
    if (!fs.existsSync(f) || skip.test(p)) return;
    if (fs.statSync(f).isDirectory()) return fs.readdirSync(f).forEach((e) => walk(path.posix.join(p, e)));
    if (/\.(png|jpg|ttf|so|lock)$/.test(p) || p.endsWith("package-lock.json") || p === "skill/test/skill.test.mjs") return;
    if (FOREIGN.test(fs.readFileSync(f).toString("latin1"))) hits.push(p);
  };
  roots.forEach(walk);
  assert.deepEqual(hits, [], "these files name a domain that is not ours");
});

test("copy rules: no em dashes, no 'lied' claims, scope stated, English only", () => {
  for (const [name, s] of [["SKILL.md", md], ["llms.txt", llms]]) {
    assert.ok(!s.includes("—"), `${name}: em dash`);
    assert.ok(!/[Ѐ-ӿ]/.test(s), `${name}: Cyrillic`);
    assert.match(s, /does not prove which weights ran/, `${name}: scope`);
    assert.match(s, /never (say|claim) a provider lied/i, `${name}: lied rule`);
  }
  assert.match(llms, /^# Apostille\n\n> /, "llms.txt header");
});
