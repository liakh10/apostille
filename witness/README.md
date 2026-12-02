# Apostille witness

An independent checker of the Apostille log. Per batch the notary posts on chain, the witness downloads the batch, recomputes it,
checks every receipt and promise, and cosigns on chain with a sample proof (the receipt at an index derived from the root and the
witness key, plus its Merkle path). Grade A notaries are checked against their TDX or SEV-SNP attestation before any cosign, and the
witness vouches for them while they are proposed. A signed head that contradicts the chain is proven as equivocation automatically;
the Fidelity Fund pays the bounty to the witness's owner. Witnesses earn a share of every settled fee for timely cosigns.

The witness trusts nothing of ours except the bytes it checks: it follows the program's own transactions over your RPC, and reads the
batch data from any mirror of the log store.

## Run it

```sh
# from the repo root
docker build -f witness/Dockerfile -t apostille-witness .
docker run -d --name apostille-witness --restart unless-stopped \
  -v $HOME/.config/apostille/witness.json:/keys/witness.json:ro -v apostille-witness:/data \
  apostille-witness --rpc https://<your rpc> --log-store https://<log mirror>/log/raw \
  --key /keys/witness.json --owner <payout pubkey>
```

Without Docker: `cd log && npm ci && cd ../witness && npm ci && node bin/witness.mjs --rpc … --log-store … --key …`.

The key file is a Solana keypair you make (`solana-keygen new -o witness.json`). It pays the Witness bond (`params.witness_bond`,
returned after `request_leave` and the unbond window), rent and fees. It is read from disk and never printed.

| option | |
|---|---|
| `--rpc` | one or more RPC URLs, comma separated (reads fall back in order) |
| `--log-store` | an HTTP mirror of the log store (`…/log/raw`) or a local directory |
| `--key`, `--owner` | the witness key; the payout and bounty address (default: the key) |
| `--no-vouch`, `--no-prove` | cosign only |
| `--ark-pin` | extra AMD ARK SHA-256 pins (see `roots/README.md`) |
| `--once`, `--interval` | one pass, or the loop period in ms (default 5000) |

State (cosigned batches, attestation results, findings) lives in `/data/state.json`.

## What it checks (CONTRACT §5, §7)
- Head: notary signature over the 140-byte head; equal to the on-chain BatchLog entry.
- Every receipt: strict decoding, this notary, this seq, its index, the notary's grade; every promise signature with its issue slot,
  after_slot ≤ issue_slot ≤ the landing slot; the recomputed RFC 9162 root; the after-slot range.
- Grade A: DCAP for TDX (Intel root pinned in `@phala/dcap-qvl`, collateral fetched by the witness), the AMD chain and minimum TCB for
  SNP, report_data bound to this notary and program, the measurement equal to an active registered build.

A cosign proves the witness held the batch data at the sampled index. It does not prove the witness ran every check; witness vouches
and findings are public.

## Tests
`npm test` runs the attestation verifiers against recorded samples (`test/fixtures/`, made under test roots by
`scripts/make-fixtures.mjs` because no TEE host exists before launch). The end-to-end run with real cosigns and fault proofs on a local
validator is `log/test/e2e/drill.mjs`.
