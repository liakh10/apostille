# Apostille log

The log store layout, the batcher (the only `post_batch` poster), the epoch crank, inclusion and epoch proofs, signed heads, and the
read-only `/log/*` API. Bytes: CONTRACT §6 (the program's `bytes.rs` wins on any difference). The indexer is `../indexer/`, the
witness `../witness/`.

## Pieces
| file | |
|---|---|
| `lib/receipt.mjs` | APOSTILLE-1 receipt codec, leaf, 135 B promise, 140 B head, cosign sample index, batch (epoch) leaf, §5 digests |
| `lib/merkle.mjs` | RFC 9162 root, inclusion and consistency proofs |
| `lib/store.mjs` | the store layout; a local directory or an HTTP mirror |
| `lib/batch.mjs` | reads a closed batch and runs the witness checks (C1–C6) |
| `lib/chain.mjs`, `lib/idl.mjs` | PDAs, the BatchLog ring, the instructions this part sends, an IDL-driven borsh codec |
| `lib/batcher.mjs` | `Batcher` (posts closed batches in seq order, never one that fails a check) and `EpochCrank` |
| `lib/prove.mjs` | a caller's promise → `assess` (included, omission, late, pending) → `prove` |
| `lib/server.mjs` | `/log/notaries`, `/log/head`, `/log/batch/:notary/:seq`, `/log/proof/:id`, `/log/raw/<store path>` |
| `lib/sim.mjs` | a stand-in notary that writes the store like the gateway (tests and drills only) |

## Run (local stack)
```sh
npm ci
node bin/server.mjs                     # 127.0.0.1:5892: /log/* and devx's /v1/*
node bin/batcher.mjs --rpc http://127.0.0.1:44899 --notary <notary pubkey> --payer <ops payer keypair.json>
node ../indexer/bin/indexer.mjs --rpc http://127.0.0.1:44899
```
The batcher needs no notary key when the program takes signed heads (post_batch with the Ed25519 instruction over the head); with
an older build it takes `--notary-key`. Status goes to `.run/batcher.json`.

## Tests
- `npm test`: Merkle (against the recursive RFC definition, sizes 1–70, consistency for every pair up to 40), receipt codec, batch
  checks with every tamper named, IDL encoding against the program's IDL, the BatchLog layout, the log service.
- `zsh test/e2e/chain.sh start && node test/e2e/drill.mjs && zsh test/e2e/chain.sh stop`: the program's quick build on 44899;
  batches posted by the batcher, cosigned by two witnesses, epochs folded, proofs checked offline, by `verify` (one hop and through the
  epoch) and by the consumer example's CPI; then the three fault drills (omission, equivocation, late), each paying its prover from the
  Fidelity Fund. Report: `<run>/drill-report.json`.
