// Test helpers: a local notary that issues receipts, batches them and signs heads, exactly as CONTRACT §3 says.
import { testPq } from "../../gateway/test/lib/pq.mjs";
import * as sdk from "../dist/index.js";

export const PROGRAM_ID = sdk.encodeBase58(new Uint8Array(32).fill(0xa9));
export const DOMAIN = sdk.encodeBase58(new Uint8Array(32).fill(0xd0)); // a test cluster genesis hash // placeholder until program commits its id
export async function keypair(seedByte) {
  const seed = new Uint8Array(32).fill(seedByte);
  const pub = await sdk.ed25519PublicKey(seed);
  return { seed, pub, address: sdk.encodeBase58(pub) };
}

export function sampleReceipt(notary, seq, index, over = {}) {
  return {
    version: 1,
    notary,
    batch_seq: String(seq),
    leaf_index: index,
    provider_id: 1,
    endpoint_id: 1,
    model_requested: "claude-haiku-5-5",
    model_reported: "claude-haiku-5-5-20261101",
    request_commit: "11".repeat(32),
    response_commit: "22".repeat(32),
    usage_in: 12 + index,
    usage_out: 34,
    provider_request_id_hash: "33".repeat(32),
    tls_spki_hash: "44".repeat(32),
    after_blockhash: "55".repeat(32),
    after_slot: "1000",
    t_start_ms: "1700000000000",
    t_end_ms: "1700000000420",
    tab: "11111111111111111111111111111111",
    flags: sdk.encodeFlags({ salted: true, grade: "B" }),
    ...over,
  };
}

// the notary's post-quantum signer: a throwaway key; APOSTILLE_PQ_PUB pins its public half for every check in this process
export const pq = await testPq();
export const pqSign = async (programId, domain, notary, seq, index, leaf, issueSlot, signer = pq) =>
  sdk.toBase64(new Uint8Array(await signer.sign(Buffer.from(sdk.promiseMessage(programId, domain, notary, seq, index, leaf, issueSlot)))));

/** Issue n receipts in one batch; returns bundles with proofs and a signed head. */
export async function makeBatch(kp, seq, n, programId = PROGRAM_ID, over = () => ({})) {
  const receipts = [];
  const leaves = [];
  for (let i = 0; i < n; i++) {
    const r = sampleReceipt(kp.address, seq, i, over(i));
    receipts.push(r);
    leaves.push(await sdk.leafOf(r));
  }
  const root = await sdk.merkleRoot(leaves);
  const headSig = await sdk.ed25519Sign(kp.seed, sdk.headMessage(programId, DOMAIN, kp.address, seq, n, root, 1000, 1000));
  const issue = 1005;
  const bundles = [];
  for (let i = 0; i < n; i++) {
    const sig = await sdk.ed25519Sign(kp.seed, sdk.promiseMessage(programId, DOMAIN, kp.address, seq, i, leaves[i], issue));
    const path = await sdk.inclusionPath(i, leaves);
    bundles.push({
      format: sdk.BUNDLE_FORMAT,
      id: `${kp.address.slice(0, 8)}-${seq}-${i}`,
      program_id: programId,
      domain: DOMAIN,
      receipt: receipts[i],
      receipt_bytes: sdk.toBase64(sdk.encodeReceipt(receipts[i])),
      leaf: sdk.toHex(leaves[i]),
      promise_sig: sdk.toHex(sig),
      pq_alg: sdk.PQ_ALG,
      pq_sig: await pqSign(programId, DOMAIN, kp.address, seq, i, leaves[i], issue),
      issue_slot: String(issue),
      batch: { seq: String(seq), size: n, root: sdk.toHex(root), first_after_slot: "1000", last_after_slot: "1000", head_sig: sdk.toHex(headSig), slot: 1150, cosigns: [], quorum: 3 },
      proof: { index: i, size: n, path: path.map(sdk.toHex) },
    });
  }
  return { bundles, root: sdk.toHex(root), leaves };
}
