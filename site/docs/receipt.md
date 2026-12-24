---
title: The receipt, byte by byte
order: 2
description: The APOSTILLE-1 receipt, its leaf, the promise, the signed batch head, the settle and reserve messages and the proofs.
---
# The receipt, byte by byte

A receipt is a fixed list of fields in a fixed order, integers little-endian, public keys as 32 raw bytes, hashes SHA-256. It is not Borsh: each of its two strings carries a one-byte length and is at most 64 bytes. A receipt is 277 bytes plus the two model strings, 405 at most. Decoders refuse another version, a longer string, trailing bytes and reserved flag bits.

| # | Field | Type | Meaning |
|---|---|---|---|
| 1 | `version` | u8 | 1 |
| 2 | `notary` | pubkey | the notary's signing key (Grade A: made inside the enclave; Grade B: our server key) |
| 3 | `batch_seq` | u64 | the batch the receipt is promised to |
| 4 | `leaf_index` | u32 | its place in that batch |
| 5 | `provider_id`, `endpoint_id` | u16, u16 | provider: 1 Anthropic, 2 OpenAI, 3 Google, 4 xAI, 5 OpenRouter. API shape: 1 Messages, 2 Chat Completions, 3 Responses, 4 generateContent |
| 6 | `model_requested`, `model_reported` | string, string | the name you asked for, the name the provider returned |
| 7 | `request_commit`, `response_commit` | hash, hash | salted commits of the canonical request and response |
| 8 | `usage_in`, `usage_out` | u32, u32 | tokens |
| 9 | `provider_request_id_hash`, `tls_spki_hash` | hash, hash | the provider's request id and the key of its TLS certificate |
| 10 | `after_blockhash`, `after_slot` | hash, u64 | a recent blockhash read from at least two RPC sources: the call happened after it |
| 11 | `t_start_ms`, `t_end_ms` | u64, u64 | the gateway's clock, informational only |
| 12 | `tab` | pubkey | the tab billed, or zero |
| 13 | `flags` | u16 | bit 0 streamed, 1 salted, 2 published, 3 and 4 the grade the receipt claims, 5 upstream error, 6 holder-exempt, 7 x402; the rest zero |

The grade that counts is the notary's registration on chain, never bits 3 and 4.

## Leaf, promise, head

Every signed message starts with its tag, then the program id and the **cluster domain** (the cluster's genesis hash, kept in the program's config), so a signature made on a test cluster or for another deployment never counts here.

| Message | Bytes | Content |
|---|---|---|
| Leaf | 32 | `sha256(0x00 ‖ "APOSTILLE-1" ‖ receipt)` |
| Promise | 167 | `"APOSTILLE-PROMISE-2" ‖ program_id ‖ domain ‖ notary ‖ batch_seq u64 ‖ leaf_index u32 ‖ leaf ‖ issue_slot u64` |
| Head | 172 | `"APOSTILLE-HEAD-2" ‖ program_id ‖ domain ‖ notary ‖ seq u64 ‖ size u32 ‖ root ‖ first_after_slot u64 ‖ last_after_slot u64` |
| Settle | 186 | `"APOSTILLE-SETTLE-2" ‖ program_id ‖ domain ‖ tab ‖ generation u64 ‖ paid_calls u64 ‖ exempt_calls u64 ‖ tokens_in u64 ‖ tokens_out u64 ‖ meter_root` |
| Reserve | 131 | `"APOSTILLE-RESERVE-1" ‖ program_id ‖ domain ‖ tab ‖ generation u64 ‖ reserved u64` |

- **Promise.** The notary's Ed25519 signature over the promise message comes back with the response. `issue_slot` is when the leaf became final; the batch is due on chain inside the merge window after it (600 slots at launch), and a later batch is a provable fault.
- **Second signature.** The notary signs `"APOSTILLE-PQ-1" ‖ promise` once more with SLH-DSA-SHA2-128s, the hash-based signature of FIPS 205 (7,856 bytes, OpenSSL's implementation). The gateway does not start without that key. The SDK, the CLI, MCP and the receipt page refuse a receipt when either signature is wrong or missing, and they check the second one against a public key pinned in advance, never one the receipt brings along. The program on Solana does not read it: see [what still rests on Ed25519](/docs#second-signature).
- **Commits.** `sha256("APOSTILLE-REQ-1" ‖ salt ‖ canonical request)` and the same with `"APOSTILLE-RESP-1"` for the response. The canonical forms are JSON Canonicalization (RFC 8785) of the request without credentials and transport fields, and of the response parsed, with a stream assembled into the provider's non-streaming shape. The commit covers the parsed answer, not the raw bytes on the wire: two streams that differ only in chunking commit alike.
- **Batch.** An RFC 9162 Merkle tree over the leaves (node prefix `0x01`). The notary signs the head and anyone may post it: the program checks the signature with the Ed25519 precompile, so the notary key never signs a Solana transaction.
- **Settle and reserve.** The same key signs the tab's cumulative meter and the part of a tab's deposit the notary holds. Both are on [Fees and tabs](fees.md).
- **Epoch.** Every 512 batches of a notary fold into one tree. A batch leaf commits its seq, size, root, posted slot, cosign count and the cosigner set, so a receipt of any age verifies with two short proofs.

## What verify returns to a program

A program that calls `verify` by CPI reads **VerifyResult version 2**: 401 bytes at fixed offsets, with the leaf, the notary's registered grade, its index and status, whether it is faulted and from which batch, the batch and its slot window, the witness count, their bonds and indexes, both commits, the hashes of both model strings, usage, the tab and the flags. `notary_status` returns **NotaryStatus version 1**, 79 bytes. Later versions only append fields. The offsets are on [Developers](/developers#verify-by-cpi).

The exact bytes, with test vectors every part of the system runs, are in `CONTRACT.md` in the repository. The receipt page shows each check as it runs; the SDK and the CLI run the same ones. The program runs all of them except the second signature.
