// Apostille audit, round 0: proof tests against the offline verifier (`@apostille/sdk`, built to sdk/dist) and the CONTRACT draft.
// Run: cd apostille/audit && node --test test/
// Each test states the SECURE behaviour. It fails while its finding (AP-NN in audit/FINDINGS.md) is open and passes once the fix lands.
import test from 'node:test';
import assert from 'node:assert/strict';
import { sdk, keypair, receipt, batch, promiseMsg, PROGRAM_A, PROGRAM_B, DOMAIN, DOMAIN_B } from '../lib/fixtures.mjs';

const salt = new Uint8Array(32).fill(7);
const enc = s => new TextEncoder().encode(s);

test('AP-01: a promise signed for one deployment does not verify under another (no cross-deployment fault evidence)', async () => {
  // A Grade B server key used on the lab/staging program (B) and on mainnet (A). The lab promise for (seq 5, index 0) carries a lab
  // leaf; mainnet's batch 5 holds a different leaf at index 0. If the promise does not bind the program id, the lab promise is valid
  // `prove_omission` evidence against the honest mainnet notary.
  const kp = await keypair(1);
  const lab = await batch(kp, 5, 1, { programId: PROGRAM_B, over: () => ({ usage_in: 999 }) });
  const res = await sdk.verifyBundle(lab.bundles[0], { programId: PROGRAM_A, domain: DOMAIN });
  const promise = res.checks.find(c => c.name === 'promise signature');
  assert.equal(promise?.ok, false, 'a promise signed for program B verifies as a promise for program A');
  // A2-09: the same program id on another cluster (devnet rehearsal) is another deployment too
  const dev = await batch(kp, 5, 1, { programId: PROGRAM_A, domain: DOMAIN_B, over: () => ({ usage_in: 998 }) });
  const r2 = await sdk.verifyBundle(dev.bundles[0], { programId: PROGRAM_A, domain: DOMAIN });
  assert.equal(r2.checks.find(c => c.name === 'promise signature')?.ok, false, 'a promise signed on another cluster verifies here');
});

test('AP-04: the grade comes from the registered Notary, not from the notary-written receipt flags', async () => {
  // A Grade B notary (operator server key) writes grade A into flags bits 3-4. Offline, nothing says the key is Grade A.
  const kp = await keypair(2);
  const b = await batch(kp, 1, 2, { over: () => ({ flags: sdk.encodeFlags({ salted: true, grade: 'A' }) }) });
  const res = await sdk.verifyBundle(b.bundles[0], { programId: PROGRAM_A });
  assert.notEqual(res.grade, 'A', `verifyBundle reports grade ${res.grade} taken from the receipt's own flags`);
});

test('AP-06: an epoch proof binds the batch sequence number (a batch root cannot be passed off under another seq)', async () => {
  // The receipt says batch_seq 9. The epoch tree is over two batch roots; the receipt's batch root sits at epoch index 0 (= seq 0).
  const kp = await keypair(3);
  const b = await batch(kp, 9, 2);
  const other = await sdk.sha256(enc('another batch root'));
  const epochLeaves = [b.root, other];
  const eroot = await sdk.merkleRoot(epochLeaves);
  const path = await sdk.inclusionPath(0, epochLeaves);
  const bundle = { ...b.bundles[0], epoch: { n: '0', root: sdk.toHex(eroot), index: 0, size: 2, path: path.map(sdk.toHex) } };
  const res = await sdk.verifyBundle(bundle, { programId: PROGRAM_A });
  assert.ok(!(res.ok && res.level === 'epoch'), 'seq 9 verified at epoch 0 index 0: the epoch leaf is the bare batch root');
});

test('AP-08a: two requests that differ upstream do not share one request_commit (int64 precision)', async () => {
  // OpenAI `seed` is an int64; the provider sees two different seeds, JCS over JS numbers commits both to one value.
  const a = '{"model":"gpt-x","seed":12345678901234567890,"messages":[]}';
  const b = '{"model":"gpt-x","seed":12345678901234567891,"messages":[]}';
  let ca, cb;
  try { ca = await sdk.commit(salt, a); cb = await sdk.commit(salt, b); } catch { return; } // refusing unsafe integers is secure
  assert.notEqual(ca, cb, 'two different upstream requests, one commit');
});

test('AP-08b: a body with duplicate keys is refused (parsers disagree on which value the provider used)', async () => {
  const dup = '{"model":"claude-opus-x","model":"claude-haiku-5-5","max_tokens":5}';
  const plain = '{"model":"claude-haiku-5-5","max_tokens":5}';
  let cd;
  try { cd = await sdk.commit(salt, dup); } catch { return; }
  assert.notEqual(cd, await sdk.commit(salt, plain), 'a duplicate-key body commits the same as the last-wins body');
});

test('AP-09a: the commit refuses a salt that is not exactly 32 bytes (salt/body boundary is fixed)', async () => {
  const body = enc('{"a":1}');
  const shifted = new Uint8Array([...salt, body[0]]);
  let c1, c2;
  try { c1 = await sdk.commit(salt, body); c2 = await sdk.commit(shifted, body.subarray(1)); } catch { return; }
  assert.notEqual(c1, c2, 'salt ‖ body and (salt ‖ body[0]) ‖ body[1..] give one commit');
});

test('AP-09b: request and response commits are domain separated', async () => {
  const has = typeof sdk.requestCommit === 'function' && typeof sdk.responseCommit === 'function';
  assert.ok(has, 'the SDK has one commit() for both sides: sha256(salt ‖ bytes) with no request/response tag');
  const x = enc('{"role":"assistant"}');
  assert.notEqual(await sdk.requestCommit(salt, x), await sdk.responseCommit(salt, x));
});

test('AP-17: a tab token names its session key and is bound to one program (audience)', async () => {
  const session = await keypair(4);
  const tab = sdk.encodeBase58(new Uint8Array(32).fill(0x33));
  const tok = await sdk.makeTabToken({ tab, expiresSlot: 5000n, sessionSecretKey: session.seed, programId: PROGRAM_A, domain: DOMAIN });
  const p = sdk.parseTabToken(tok);
  assert.ok(p.sessionKey || p.session_key || p.sessionPublicKey, 'the token carries no session public key: the gateway only has sha256(pubkey) on chain and cannot check the signature');
  const tokB = await sdk.makeTabToken({ tab, expiresSlot: 5000n, sessionSecretKey: session.seed, programId: PROGRAM_B, domain: DOMAIN });
  const tokD = await sdk.makeTabToken({ tab, expiresSlot: 5000n, sessionSecretKey: session.seed, programId: PROGRAM_A, domain: DOMAIN_B });
  assert.notEqual(tok, tokD, 'the token is the same on every cluster (A2-09)');
  assert.notEqual(tok, tokB, 'the token is the same for every program/gateway: one captured by a look-alike gateway spends the tab');
});

test('AP-19: "included" means an authenticated root (signed head or a root the caller pinned), not any root in the bundle', async () => {
  // A genuine promise, wrapped by anyone in a one-leaf "batch" whose root is the leaf itself, with no head signature.
  const kp = await keypair(5);
  const b = await batch(kp, 3, 1, { headSig: false });
  const res = await sdk.verifyBundle(b.bundles[0], {});
  assert.ok(!(res.ok && res.level === 'included'), 'level "included" for a root nobody signed and nobody pinned');
});

test('control: an honest bundle of the fixtures verifies (so the refusals above are about the findings)', async () => {
  const kp = await keypair(9);
  const b = await batch(kp, 4, 2);
  const r = await sdk.verifyBundle(b.bundles[1], { programId: PROGRAM_A });
  assert.ok(r.ok && r.level === 'included', JSON.stringify(r.checks.filter(c => !c.ok)));
});
