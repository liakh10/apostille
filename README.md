# Apostille

Change one setting, and every AI call comes back with a receipt the chain can check.

Point an OpenAI- or Anthropic-compatible client at the Apostille gateway (`ANTHROPIC_BASE_URL` / `OPENAI_BASE_URL`). Your own
provider key passes through untouched. The response is unchanged, plus a receipt: which provider and exact model answered, salted
hashes of exactly what was asked and exactly what came back, the provider's request id, the provider certificate, and the slot window.
Receipts are batched into Merkle roots anchored on Solana, co-signed by independent witnesses, and verifiable on a public page,
offline with the SDK, through MCP, or inside any Solana program by CPI.

Status: specification stage. Nothing is deployed. The build starts after review.

Planned layout: `program/` (Anchor), `gateway/` + `enclave/` (the sealed proxy and its reproducible image), `log/`, `witness/`,
`indexer/`, `sdk/`, `api/v1/`, `cli/`, `mcp/`, `skill/`, `recipes/`, `audit/`, `fuzz/`, site at the root, `CONTRACT.md`.
