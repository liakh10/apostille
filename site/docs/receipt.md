---
title: The receipt, byte by byte
order: 2
description: The APOSTILLE-1 receipt, its leaf, the promise, the signed batch head and the proofs.
---
# The receipt, byte by byte

A receipt is a fixed list of fields encoded with Borsh, little-endian. Strings carry a one-byte length and are at most 64 bytes; hashes are SHA-256.

| # | Field | Type | Meaning |
|---|---|---|---|
| 1 | `version` | u8 | 1 |
| 2 | `notary` | pubkey | the enclave's signing key |
| 3 | `batch_seq` | u64 | the batch the receipt is promised to |
| 4 | `leaf_index` | u32 | its place in that batch |
| 5 | `provider_id`, `endpoint_id` | u16, u16 | 1 Anthropic, 2 OpenAI, 3 Google, 4 xAI, 5 OpenRouter |
| 6 | `model_requested`, `model_reported` | string, string | the name you asked for, the name the provider returned |
| 7 | `request_commit`, `response_commit` | hash, hash | salted commits of the canonical request and response |
| 8 | `usage_in`, `usage_out` | u32, u32 | tokens |
| 9 | `provider_request_id_hash`, `tls_spki_hash` | hash, hash | the provider's request id and its certificate key |
| 10 | `after_blockhash`, `after_slot` | hash, u64 | a recent blockhash: the call happened after it |
| 11 | `t_start_ms`, `t_end_ms` | u64, u64 | the enclave clock, informational only |
| 12 | `tab` | pubkey | the tab billed, or zero |
| 13 | `flags` | u16 | streamed, salted, published, claimed grade, upstream error, exempt, x402 |

## Leaf, promise, head

- **Leaf** = `sha256(0x00 ‖ "APOSTILLE-1" ‖ borsh(receipt))`.
- **Promise** = the notary's Ed25519 signature over `"APOSTILLE-PROMISE-1" ‖ batch_seq ‖ leaf_index ‖ leaf`, returned with the response.
- **Commits** = `sha256("APOSTILLE-REQ-1" ‖ salt ‖ canonical request)` and the same with `"APOSTILLE-RESP-1"` for the response. The canonical forms are JSON Canonicalization (RFC 8785) of the request without auth and transport fields, and of the response assembled from the stream into the provider's non-streaming shape.
- **Batch** = an RFC 9162 Merkle tree over the leaves (node prefix `0x01`). The notary signs a head, `"APOSTILLE-HEAD-1" ‖ program ‖ notary ‖ seq ‖ size ‖ root ‖ first and last after slot`, and posts the root on chain.
- **Epoch** = batch roots folded into one tree per notary every 576 batches, so a receipt of any age verifies with two short proofs.

The exact bytes, with test vectors every part of the system runs, are in `CONTRACT.md` in the repository. The receipt page shows each check as it runs; the SDK, the CLI and the program run the same ones.
