# Apostille log

The log store layout, the batcher (the only `post_batch` poster), the epoch crank, inclusion and epoch proofs, signed heads, and the
read-only `/log/*` API. Bytes: CONTRACT §6 (the program's `bytes.rs` wins on any difference). The indexer is `../indexer/`, the
witness `../witness/`.

## Pieces
| file | |
|---|---|
| `lib/receipt.mjs` | APOSTILLE-1 receipt codec, leaf, promise (167 B), head (172 B), settle (186 B), reserve (131 B) with the cluster domain, cosign sample index, batch (epoch) leaf, §5 digests |
| `lib/merkle.mjs` | RFC 9162 root, inclusion and consistency proofs |
| `lib/store.mjs` | the store layout; a local directory or an HTTP mirror |
| `lib/batch.mjs` | reads a closed batch and runs the witness checks (C1–C6) |
| `lib/chain.mjs`, `lib/idl.mjs` | PDAs, the BatchLog ring, the instructions this part sends, an IDL-driven borsh codec |
| `lib/batcher.mjs` | `Batcher` (activates its notary, posts closed batches in seq order, never one that fails a check; lag alert) and `EpochCrank` |
| `lib/settler.mjs` | `Settler`: `reserve`, `settle` (close, threshold, daily; Holder for exempt calls) and `free_meter` from the gateway's signed `/meter/:tab` |
| `lib/drillkit.mjs`, `bin/drill.mjs` | fault drills on a local chain; `bin/drill.mjs --kind all --json` is the lab hook |
| `lib/prove.mjs` | a caller's promise → `assess` (included, omission, late, pending) → `prove` |
| `lib/server.mjs` | `/log/notaries`, `/log/head`, `/log/batch/:notary/:seq`, `/log/proof/:id`, `/log/raw/<store path>` |
| `lib/sim.mjs` | a stand-in notary that writes the store like the gateway (tests and drills only) |

## Run (local stack)
```sh
npm ci
node bin/server.mjs                     # 127.0.0.1:5892: /log/* and devx's /v1/*
node bin/batcher.mjs --rpc http://127.0.0.1:44899 --notary <notary pubkey> --payer <ops payer keypair.json> --gateway http://127.0.0.1:5891
node ../indexer/bin/indexer.mjs --rpc http://127.0.0.1:44899
```
The batcher needs no notary key: post_batch, reserve and settle carry the notary's signed message through the Ed25519 instruction, any
payer submits. With `--gateway` the same process settles the tabs the gateway meters. Status goes to `.run/batcher.json`.

## Tests
- `npm test`: Merkle (against the recursive RFC definition, sizes 1–70, consistency for every pair up to 40), receipt codec, batch
  checks with every tamper named, IDL encoding against the program's IDL, the BatchLog layout, the log service.
- `zsh test/e2e/run.sh`: the program's quick build on a fresh local chain (44899): batches posted by the batcher, cosigned by
  witnesses, epochs folded, proofs checked offline, by `verify` (one hop and through the epoch) and by the consumer example's CPI,
  the settler (reserve, threshold and closing settles, Holder, free_meter), the four fault drills (omission, equivocation, late,
  omission through the epoch), then the settler and batcher against the live gateway (`test/e2e/gateway-settle.mjs`) and the lab
  hook. Reports in the run directory.
