# Post-Quantum Apostille

Change one setting, and every AI call comes back with a receipt the chain can check.

Point an OpenAI- or Anthropic-compatible client at the Apostille gateway (`ANTHROPIC_BASE_URL` / `OPENAI_BASE_URL`). Your own
provider key passes through untouched. The response is unchanged, plus a receipt: which provider and exact model answered, salted
hashes of exactly what was asked and exactly what came back, the provider's request id, the provider certificate, and the slot window.
Receipts are batched into Merkle roots anchored on Solana, co-signed by independent witnesses, and verifiable on a public page,
offline with the SDK, through MCP, or inside any Solana program by CPI.

Every receipt is signed twice over the same promise: Ed25519 and SLH-DSA-SHA2-128s (FIPS 205, OpenSSL's implementation). A verifier
refuses a receipt when either signature is wrong or missing. The batch on Solana, the witnesses, tabs and `verify` by CPI still rest on
Ed25519; `site/docs/index.md` lists what the second signature does not cover.

The gateway needs `APOSTILLE_PQ_KEY` (a PEM file, chmod 600, or the PEM itself; `node gateway/scripts/make-pq-key.mjs <file>` makes one)
and does not start without it. Verifiers pin the public half in `APOSTILLE_PQ_PUB`. Both sides need Node 24.8+ or OpenSSL 3.5+
(`APOSTILLE_OPENSSL` names the binary).

Layout: `program/` (Anchor), `gateway/` + `enclave/` (the sealed proxy and its reproducible image), `log/`, `witness/`,
`indexer/`, `sdk/`, `api/v1/`, `cli/`, `mcp/`, `skill/`, `recipes/`, `audit/`, `fuzz/`, site at the root, `CONTRACT.md`.
