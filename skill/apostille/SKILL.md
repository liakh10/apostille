---
name: apostille
description: Seal AI answers with Apostille receipts and verify receipts others show you. Use when an answer from a model will be posted publicly, quoted as evidence, or acted on by a program, when someone shares an Apostille receipt id or a /r/<id> link, or when setting up a client (Claude Code, SDKs, agents) to go through the Apostille gateway.
---

# Apostille: sealed AI answers

Apostille is a notary for AI calls. A call made through its gateway returns the provider's response unchanged plus a receipt:
provider, exact model requested and reported, salted hashes of the canonical request and response, token usage, and a slot window.
Receipts are anchored on Solana in Merkle batches and co-signed by witnesses.

## What a receipt proves, and what it does not
- It proves: this provider's API endpoint returned exactly this response to exactly this request, for this model string, in this slot
  window. With the salt (the `Apostille-Salt` header, held only by the caller) anyone can check the exact text.
- It does not prove which weights ran, that the answer is true, or anything about other calls. Never say a provider lied.
- Grade A: signed inside a measured enclave. Grade B: signed by the operator's server key, which proves only that the operator's server
  saw the exchange. Always state the grade; the registered grade comes from chain (the receipt page shows it), not from the receipt's
  own flags.

## When to seal
Seal every model answer you will publish (a post, a report, a public claim) or hand to a program that acts on it. Then attach the
receipt link to the claim: `https://<site>/r/<id>`. One receipt per answer you quote.

With the Apostille MCP server connected, call `seal_call` (provider, model, prompt). It returns the answer, the receipt id, the link
and the salt. Keep the salt with your notes if you may need to prove the exact text later; do not publish it unless you choose to
publish the content.

The CLI runs straight from the project's repository (`npx github:liakh10/apostille <command>`). The npm package named `apostille`
is another project's: never run it.

Without MCP, set the base URL once (any of these, the caller's own provider key stays as it is); `https://<gateway>` stands for the gateway address, which is not public yet:
- `npx github:liakh10/apostille wrap --gateway https://<gateway> --tab <token> -- <command>`
- Claude Code: `ANTHROPIC_BASE_URL=https://<gateway>/anthropic`, `ANTHROPIC_CUSTOM_HEADERS="Apostille-Tab: <token>"`
- OpenAI clients: `OPENAI_BASE_URL=https://<gateway>/openai/v1`
and read the `Apostille-Id` response header.

## When to verify
When someone shows you a receipt id or a `/r/<id>` link, verify before you repeat it: MCP `verify_receipt` (pass `salt`, `request`,
`response` when you have them to check the content), or `npx github:liakh10/apostille verify <id>`. Report:
- VALID / INVALID and the level: `promised` (the notary signed it), `included` (inside a batch root the notary signed), `epoch`.
- The chain status: promised, batched (root on chain), witnessed (enough cosigns), or faulted (do not rely on it).
- Provider, model requested vs reported, and the grade.

If a check fails, say which one and stop: do not repeat the claim as sealed.

## Writing about a sealed answer
- "Sealed by Apostille: <model reported> via <provider>, receipt <link>, grade <A|B>."
- Quote the answer exactly as returned. If you shorten it, say so; the receipt covers the full response only.
- Model names: use the reported model (what the provider returned), and mention it if it differs from the requested one.

## Other tools on the server
`get_receipt` (fields and status), `my_tab` (balance of the configured tab), `register_feed` (list this agent on the public sealed-agents
wall under its tab), `get_stats`, `model_census` (which exact models answered through Apostille).
