# Changelog

Every change that reaches the public site, the gateway, the program or the API is written up here, with incidents and their fixes.

## Unreleased

- New name: Post-Quantum Apostille, ticker PQA. The program, its id, the receipt format and the `Apostille-*` headers are unchanged.
- Every receipt carries a second signature, SLH-DSA-SHA2-128s (FIPS 205). The gateway refuses to start without the key; the SDK, CLI, MCP and receipt page refuse a receipt when either signature is wrong or missing. `POST /v1/pq/verify` runs the check for browsers. The program does not read it.
- Phase 0 on a local validator: the program, the gateway in Grade B, the log and batcher, two witnesses, the SDK, CLI and MCP server, and this site.
- Receipt pages verify in the browser with the Apostille SDK: leaf, promise, inclusion, signed head, published commits.
