#!/usr/bin/env node
// The last step of the Vercel build (vercel.json buildCommand): the site is served from the repository root, so whatever is
// left there after the build is public. The build inputs have done their work by now and are removed from the build
// directory; what never has to reach Vercel at all is in .vercelignore.
//   node site/prune.mjs --after-build    on Vercel (VERCEL=1): remove the paths below
//   node site/prune.mjs                  anywhere else: print what would go and remove nothing
// Kept: the built pages (the root, docs/, reports/), ui/, config.js, favicon.svg, llms.txt, skill/, api/ and what its
// functions load (sdk/dist, mcp/, node_modules).
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

/** build inputs only: the page sources and their build, the report sources (site/build.mjs renders them into /reports) */
export const PRUNE = ['site', 'audit', 'audit2', 'fuzz', 'docs-src',
  ...['program', 'gateway', 'enclave', 'log', 'witness', 'indexer', 'sdk', 'cli', 'mcp'].map(part => `${part}/reports`)];
/** in these directories only the sources go: the notes and specs at the root (CHANGELOG.md is built into /changelog), reports/*.md */
export const PRUNE_FILES = [['.', /\.md$/], ['reports', /\.md$/]];

export function prune(root, { dry = false } = {}) {
  const gone = [];
  for (const p of PRUNE) {
    const f = path.join(root, p);
    if (!fs.existsSync(f)) continue;
    gone.push(p);
    if (!dry) fs.rmSync(f, { recursive: true, force: true });
  }
  for (const [dir, re] of PRUNE_FILES) {
    const d = path.join(root, dir);
    if (!fs.existsSync(d)) continue;
    for (const e of fs.readdirSync(d, { withFileTypes: true })) {
      if (!e.isFile() || !re.test(e.name)) continue;
      gone.push(path.posix.join(dir, e.name));
      if (!dry) fs.rmSync(path.join(d, e.name));
    }
  }
  return gone;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
  const live = process.argv.includes('--after-build') && process.env.VERCEL === '1';
  const gone = prune(root, { dry: !live });
  console.log(`${live ? 'removed from the build directory' : 'not a Vercel build, nothing removed; would remove'}: ${gone.join(', ') || 'nothing'}`);
}
