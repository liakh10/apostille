// Audit fixtures: a local notary built only from the SDK's public exports (no imports from other parts' tests).
// The audit never trusts these helpers to be right about the contract: each proof test states the secure behaviour itself.
import * as sdk from '../../sdk/dist/index.js';

export { sdk };

export const PROGRAM_A = sdk.encodeBase58(new Uint8Array(32).fill(0xa1)); // "mainnet" deployment
export const PROGRAM_B = sdk.encodeBase58(new Uint8Array(32).fill(0xb2)); // "staging / lab" deployment, same notary key
export const ZERO_KEY = '11111111111111111111111111111111';

export async function keypair(seedByte) {
  const seed = new Uint8Array(32).fill(seedByte);
  const pub = await sdk.ed25519PublicKey(seed);
  return { seed, pub, address: sdk.encodeBase58(pub) };
}

export function receipt(notary, seq, index, over = {}) {
  return {
    version: 1,
    notary,
    batch_seq: String(seq),
    leaf_index: index,
    provider_id: 1,
    endpoint_id: 1,
    model_requested: 'claude-haiku-5-5',
    model_reported: 'claude-haiku-5-5',
    request_commit: '11'.repeat(32),
    response_commit: '22'.repeat(32),
    usage_in: 10,
    usage_out: 20,
    provider_request_id_hash: '33'.repeat(32),
    tls_spki_hash: '44'.repeat(32),
    after_blockhash: '55'.repeat(32),
    after_slot: '1000',
    t_start_ms: '1',
    t_end_ms: '2',
    tab: ZERO_KEY,
    flags: sdk.encodeFlags({ salted: true, grade: 'B' }),
    ...over,
  };
}

/** The promise message for a deployment, whatever shape the SDK settles on (program id first when the SDK takes it). */
export const ISSUE_SLOT = '1000';
export function promiseMsg(programId, seq, index, leaf, notary) {
  const n = sdk.promiseMessage.length;
  if (n >= 6) return sdk.promiseMessage(programId, notary, seq, index, leaf, ISSUE_SLOT);
  return n >= 4 ? sdk.promiseMessage(programId, seq, index, leaf) : sdk.promiseMessage(seq, index, leaf);
}

/** One batch of n receipts by `kp`, promises signed for `programId`, a signed head; returns bundles with proofs. */
export async function batch(kp, seq, n, { programId = PROGRAM_A, over = () => ({}), headSig = true } = {}) {
  const receipts = [];
  const leaves = [];
  for (let i = 0; i < n; i++) {
    const r = receipt(kp.address, seq, i, over(i));
    receipts.push(r);
    leaves.push(await sdk.leafOf(r));
  }
  const root = await sdk.merkleRoot(leaves);
  // extra args are ignored by an SDK whose head has fewer fields
  const head = await sdk.ed25519Sign(kp.seed, sdk.headMessage(programId, kp.address, seq, n, root, 1000, 1000));
  const bundles = [];
  for (let i = 0; i < n; i++) {
    const sig = await sdk.ed25519Sign(kp.seed, promiseMsg(programId, seq, i, leaves[i], kp.address));
    const path = await sdk.inclusionPath(i, leaves);
    bundles.push({
      format: sdk.BUNDLE_FORMAT,
      program_id: programId,
      receipt: receipts[i],
      leaf: sdk.toHex(leaves[i]),
      promise_sig: sdk.toHex(sig),
      issue_slot: ISSUE_SLOT,
      batch: { seq: String(seq), size: n, root: sdk.toHex(root), first_after_slot: '1000', last_after_slot: '1000', ...(headSig ? { head_sig: sdk.toHex(head) } : {}) },
      proof: { index: i, size: n, path: path.map(sdk.toHex) },
    });
  }
  return { bundles, root, leaves };
}
