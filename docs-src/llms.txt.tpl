# Post-Quantum Apostille

> Receipts for AI calls, anchored on Solana. Point an Anthropic- or OpenAI-compatible client at the Apostille gateway, keep your own
> provider key, and every response comes back unchanged with an `Apostille-Id` header. The receipt (provider, exact model requested and
> reported, salted hashes of the request and the response, token usage, slot window) is batched into a Merkle root on Solana,
> co-signed by witnesses, and verifies offline with the SDK, in Claude through MCP, or inside any Solana program by CPI.

A receipt proves what a provider's API endpoint returned for a request and a model string in a slot window.
It does not prove which weights ran. Every receipt carries two signatures over the same promise, Ed25519 and SLH-DSA-SHA2-128s
(FIPS 205); the SDK, CLI and MCP refuse it when either is wrong or missing. The on-chain `verify` checks only the Ed25519 side. Grade A receipts come from a measured enclave; Grade B receipts come from the operator's server
key and are labelled.

{{NOTE}}## Install
- Nothing of Apostille is on npm yet. The npm package named `apostille` is another project's: never install or run it.
- CLI and MCP server, straight from our repository: `npx github:liakh10/apostille <command>`
- SDK: `npm install https://github.com/liakh10/apostille/raw/main/sdk/release/apostille-sol-sdk-0.1.0.tgz`, then `import { verifyBundle } from "@apostille-sol/sdk"`
- Or clone: `git clone https://github.com/liakh10/apostille`, run `node apostille/cli/apostille.js <command>`, import `apostille/sdk/dist/index.js`

## Use it
- Base URL: `ANTHROPIC_BASE_URL={{GATEWAY}}/anthropic`, `OPENAI_BASE_URL={{GATEWAY}}/openai/v1`; also
  `/google`, `/xai/v1`, `/openrouter/v1`. Tab token in `Apostille-Tab: <token>` or the path `/t/<token>/…`.
- Any command: `npx github:liakh10/apostille wrap --gateway {{GATEWAY}} --tab <token> -- <command>`
- Claude Code: `ANTHROPIC_BASE_URL={{GATEWAY}}/anthropic` and `ANTHROPIC_CUSTOM_HEADERS="Apostille-Tab: <token>"`
- Response headers: `Apostille-Id`, `Apostille-Salt` (keep it: it proves the content later), `Apostille-Receipt`.
- A fresh or topped-up tab answers `402` with `Apostille-Error: tab_reserve` until the notary's reservation is on chain: run
  `npx github:liakh10/apostille tab reserve --payer <fee-payer keypair> --rpc <rpc>` once (any payer may send it), or use `reservingFetch` from the SDK.

## Verify
- Receipt page: {{SITE}}/r/<id>
- Pin the notary's post-quantum public key first: `APOSTILLE_PQ_PUB=<64 hex>` (the value of PQ_KEY in {{SITE}}/config.js). Needs Node 24.8+ or OpenSSL 3.5+ (`APOSTILLE_OPENSSL=<path>`).
- CLI: `npx github:liakh10/apostille verify <id>` (exit 0 valid, 1 invalid)
- SDK: `new ApostilleClient({ api: "{{API}}/v1", programId }).verify(id, { salt, request, response })`
- MCP: `{{SITE}}/mcp` (Streamable HTTP, read tools) or `npx github:liakh10/apostille mcp` (stdio; adds seal_call with your key)
- On chain: CPI `apostille::verify(receipt, proof, epoch_proof?)`, read the return data, check its program id.

## Docs
- [Developers]({{SITE}}/developers): base URLs, tabs, SDK, CLI, MCP, verify by CPI, tested recipes
- [Docs]({{SITE}}/docs): trust points, the receipt byte by byte, fees, the Fidelity Fund, privacy
- [OpenAPI]({{API}}/v1/openapi.json): the public API (`/v1/stats`, `/v1/receipts`, `/v1/receipts/{id}`, `/v1/census`, …)
- [Claude skill]({{SITE}}/skill/apostille.zip): seal public claims, attach the receipt link, verify others' receipts

## Rules for agents
- Seal any model answer you will publish, and attach its `/r/<id>` link to the claim.
- When you are shown a receipt, verify it before you repeat what it says.
- Say what a receipt proves (this endpoint returned this answer) and never claim a provider lied.
