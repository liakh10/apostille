// test/vectors/canon.json is what scripts/vectors.mjs computes today, and the two live captures (real Haiku 5.5 through the gateway)
// recompute: commits from the bytes on the wire, leaf from the receipt bytes, the commits inside the receipt.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import * as canon from '../src/canon.mjs';
import { SseParser } from '../src/sse.mjs';
import { jcs, parseStrict } from '../src/json.mjs';
import { decodeReceipt, leafOf } from '../src/receipt.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));

test('canon vectors are current (scripts/vectors.mjs --check) and refused inputs stay refused', () => {
  execFileSync(process.execPath, [path.join(here, '../scripts/vectors.mjs'), '--check']);
  const v = JSON.parse(fs.readFileSync(path.join(here, 'vectors/canon.json'), 'utf8'));
  for (const r of v.refused) assert.throws(() => parseStrict(r), /strict json/);
  for (const c of v.cases) {
    assert.ok(!c.request_envelope_jcs.includes('never-committed'), 'credentials never enter a commit');
    if (c.buffered_response_commit) assert.equal(c.buffered_response_commit, c.response_commit, c.label + ': stream and buffered answer commit alike');
  }
});

for (const kind of ['buffered', 'stream']) {
  const f = path.join(here, `vectors/live-anthropic-${kind}.json`);
  test(`live capture (${kind}): commits and leaf recompute from the wire bytes`, { skip: !fs.existsSync(f) && 'no live capture' }, () => {
    const v = JSON.parse(fs.readFileSync(f, 'utf8'));
    const salt = Buffer.from(v.salt, 'hex');
    const bytes = Buffer.from(v.response_bytes_b64, 'base64');
    let env;
    if (kind === 'stream') { const a = canon.assembler('anthropic.messages'); const p = new SseParser(e => a.event(e)); p.push(bytes); p.end(); env = canon.responseEnvelopeStream(200, a.finish()); }
    else env = canon.responseEnvelopeBuffered(200, bytes);
    assert.equal(jcs(env), jcs(v.response_envelope));
    const r = decodeReceipt(Buffer.from(v.receipt_hex, 'hex'));
    assert.equal(canon.responseCommit(salt, env).toString('hex'), r.response_commit.toString('hex'));
    assert.equal(canon.requestCommit(salt, v.request_envelope).toString('hex'), r.request_commit.toString('hex'));
    assert.equal(leafOf(Buffer.from(v.receipt_hex, 'hex')).toString('hex'), v.leaf);
    assert.ok(r.model_reported.startsWith('claude-haiku-5-5'));
  });
}
