import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { execFileSync } from "node:child_process";

const md = fs.readFileSync(new URL("../apostille/SKILL.md", import.meta.url), "utf8");
const llms = fs.readFileSync(new URL("../../llms.txt", import.meta.url), "utf8");

test("SKILL.md has valid front matter (name, description within limits)", () => {
  const m = /^---\nname: ([a-z0-9-]+)\ndescription: (.+)\n---\n/.exec(md);
  assert.ok(m, "front matter");
  assert.equal(m[1], "apostille");
  assert.ok(m[2].length > 50 && m[2].length <= 1024, `description ${m[2].length} chars`);
});

test("the zip holds exactly the current SKILL.md", () => {
  const out = execFileSync("unzip", ["-p", new URL("../apostille.zip", import.meta.url).pathname, "apostille/SKILL.md"]).toString();
  assert.equal(out, md, "run skill/build.sh");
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
