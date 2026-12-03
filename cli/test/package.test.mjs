// How people get the CLI and the SDK while nothing is on npm: `npx github:liakh10/apostille <command>` (the root package.json's bin and
// files) and the SDK release tarball installed by URL. The npm package named `apostille` is another project's, so no instruction may
// lead there; these tests keep the two real forms working.
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), "../..");
const json = (p) => JSON.parse(fs.readFileSync(path.join(ROOT, p), "utf8"));
const root = json("package.json");

/** npm `files` patterns as used here: a file, a directory ("dir/"), or one-level "dir/*.js". */
function covered(file, patterns) {
  return patterns.some((p) => (p.endsWith("/") ? file.startsWith(p) : p.includes("*") ? new RegExp(`^${p.replace(/[.+?^${}()|[\]\\]/g, "\\$&").replace("\\*", "[^/]*").replace("*", "[^/]*")}$`).test(file) : file === p));
}

test("npx github:liakh10/apostille runs cli/apostille.js, and the packed files hold everything it loads", () => {
  assert.deepEqual(root.bin, { apostille: "cli/apostille.js" });
  assert.ok(fs.readFileSync(path.join(ROOT, root.bin.apostille), "utf8").startsWith("#!/usr/bin/env node"));
  assert.ok(fs.statSync(path.join(ROOT, root.bin.apostille)).mode & 0o111, "the bin is executable");
  assert.ok(!root.scripts?.prepare && !root.scripts?.postinstall && !root.scripts?.install, "no install-time scripts: a git install runs nothing");
  // the static and dynamic relative imports from the CLI and the MCP entry points
  const seen = new Set();
  const walk = (file) => {
    if (seen.has(file)) return;
    seen.add(file);
    const src = fs.readFileSync(path.join(ROOT, file), "utf8");
    const specs = [...src.matchAll(/(?:from\s+|import\(\s*)["'](\.{1,2}\/[^"']+)["']/g)].map((m) => m[1]);
    // cli loads the MCP server through path.join(here, "..", "mcp", "stdio.js")
    if (file === "cli/apostille.js") specs.push("../mcp/stdio.js");
    for (const s of specs) walk(path.posix.normalize(path.posix.join(path.posix.dirname(file), s)));
  };
  walk("cli/apostille.js");
  walk("mcp/http.js");
  assert.ok(seen.has("sdk/dist/index.js") && seen.has("mcp/tools.js") && seen.has("api/v1/_core.js") && seen.has("sdk/dist/reserve.js"), [...seen].join(" "));
  for (const f of seen) assert.ok(covered(f, root.files), `${f} is loaded by the CLI but not in package.json files`);
  // every directory with ES modules ships its package.json ("type": "module")
  for (const dir of new Set([...seen].map((f) => f.split("/").slice(0, f.startsWith("api/v1/") ? 2 : 1).join("/")))) {
    const pj = `${dir}/package.json`;
    assert.ok(covered(pj, root.files), `${pj} must ship`);
    assert.equal(json(pj).type, "module", pj);
  }
  assert.ok(covered("api/v1/openapi.json", root.files));
  // nothing else of the repository is packed
  for (const no of ["program/idl/apostille.json", "gateway/src/server.mjs", "site/build.mjs", "cli/test/cli.test.mjs", "sdk/src/index.ts", "recipes/README.md", "config.js"]) assert.ok(!covered(no, root.files), no);
});

test("the SDK release tarball is the current sdk/dist under the name the docs import", () => {
  const sdk = json("sdk/package.json");
  assert.equal(sdk.name, "@apostille-sol/sdk");
  assert.ok(!sdk.dependencies || Object.keys(sdk.dependencies).length === 0, "the SDK has no dependencies");
  const tgz = `sdk/release/apostille-sol-sdk-${sdk.version}.tgz`;
  assert.ok(fs.existsSync(path.join(ROOT, tgz)), `${tgz} is missing: cd sdk && npm run pack`);
  assert.deepEqual(fs.readdirSync(path.join(ROOT, "sdk/release")), [path.basename(tgz)], "one release file, the current version");
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "apostille-sdk-rel-"));
  try {
    execFileSync("tar", ["xzf", path.join(ROOT, tgz), "-C", dir]);
    assert.equal(JSON.parse(fs.readFileSync(path.join(dir, "package/package.json"), "utf8")).name, "@apostille-sol/sdk");
    const list = (d, base = d) => fs.readdirSync(d, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? list(path.join(d, e.name), base) : [path.relative(base, path.join(d, e.name))])).sort();
    const want = list(path.join(ROOT, "sdk/dist"));
    assert.deepEqual(list(path.join(dir, "package/dist")), want);
    for (const f of want) assert.ok(fs.readFileSync(path.join(dir, "package/dist", f)).equals(fs.readFileSync(path.join(ROOT, "sdk/dist", f))), `${f} in the release differs from sdk/dist: cd sdk && npm run pack`);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
  // the install line in the docs points at this very file
  const url = `https://github.com/liakh10/apostille/raw/main/${tgz}`;
  for (const doc of ["docs-src/developers.md", "docs-src/llms.txt.tpl", "site/pages/developers.html", "llms.txt", "developers.html"]) assert.ok(fs.readFileSync(path.join(ROOT, doc), "utf8").includes(`npm install ${url}`), `${doc} must give the release URL`);
});
