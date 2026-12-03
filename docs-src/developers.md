---
title: Developers
description: One base URL per provider, tabs and tokens, the SDK, the CLI, the MCP server, verify by CPI, the public API. Every recipe here runs in CI against a local gateway.
---
# Developers

Point an Anthropic- or OpenAI-compatible client at the gateway and keep your own provider key. The response comes back byte for
byte, plus an `Apostille-Id` header. The receipt is at `/r/<id>`; its batch lands on Solana within a few hundred slots and is
co-signed by witnesses. Every snippet on this page is a file in `recipes/` that `cd recipes && npm test` runs against a real local
gateway (Grade B lab, mock provider), and every receipt it produces is verified with the Apostille SDK.

In this file `https://<gateway>` stands for the gateway base URL (`API_BASE` in `config.js`) and `https://<site>` for the site's own
address; the published pages, `/llms.txt` and the skill fill both in from `config.js` at build time (`docs-src/publish.mjs`).

## Install

Nothing of Apostille is on npm yet. **The npm package named `apostille` belongs to another project: do not install or run it.** Run
the CLI and the MCP server straight from this repository, and install the SDK from the release file in it:

```sh
npx github:liakh10/apostille help                         # the CLI (and `… mcp` for the MCP server), fetched from GitHub
npm install https://github.com/liakh10/apostille/raw/main/sdk/release/apostille-sol-sdk-0.1.0.tgz
```

```js
import { verifyBundle, ApostilleClient } from "@apostille-sol/sdk";   // the name the release file installs under
```

Or clone and use the files directly: `git clone https://github.com/liakh10/apostille && node apostille/cli/apostille.js help`,
and import `./apostille/sdk/dist/index.js`. The SDK has no dependencies.

## Base URL

| Client | Setting | Notes |
|---|---|---|
| Anthropic SDKs, Claude Code | `ANTHROPIC_BASE_URL=https://<gateway>/anthropic` | the bare origin works too |
| OpenAI SDKs | `OPENAI_BASE_URL=https://<gateway>/openai/v1` | Chat Completions and Responses |
| Google | `https://<gateway>/google` | `generateContent` and the OpenAI-compatible path |
| xAI | `https://<gateway>/xai/v1` | Chat Completions |
| OpenRouter | `https://<gateway>/openrouter/v1` | the receipt records the routed provider it reports |
| Vercel AI SDK, Eliza | `…/anthropic/v1` or `…/openai/v1` | these clients expect `/v1` in the base URL |

Your tab rides in a header, `Apostille-Tab: <token>`, or in the path when a client cannot add headers:
`https://<gateway>/t/<token>/openai/v1`. Prefer the header: paths end up in logs.

One command sets all of it for any program:

```sh
npx github:liakh10/apostille wrap --gateway https://<gateway> --tab "$APOSTILLE_TAB" -- python my_agent.py
npx github:liakh10/apostille env  --gateway https://<gateway> --tab "$APOSTILLE_TAB"   # prints export lines instead
```

`wrap` sets `ANTHROPIC_BASE_URL`, `ANTHROPIC_CUSTOM_HEADERS`, `OPENAI_BASE_URL`, `OPENAI_API_BASE`, `GOOGLE_GEMINI_BASE_URL`,
`XAI_BASE_URL`, `OPENROUTER_BASE_URL`, `APOSTILLE_GATEWAY` and `APOSTILLE_TAB`. It never touches your provider keys.

## Claude Code

```sh
export ANTHROPIC_BASE_URL=https://<gateway>/anthropic
export ANTHROPIC_CUSTOM_HEADERS="Apostille-Tab: $APOSTILLE_TAB"
claude
```

Tested in `recipes/test/recipes.test.mjs` ("Claude Code env"): a request built from exactly these two values is sealed and its
receipt verifies.

## Cursor and other OpenAI-compatible tools

Settings → Models → Override OpenAI Base URL: `https://<gateway>/t/<token>/openai/v1`, keep your OpenAI key. Cursor cannot
add headers, so the token is in the path. Tested with a streamed Chat Completions request in the same file; a broken token is refused
before anything goes to the provider.

## Anthropic SDK (TypeScript)

`recipes/js/anthropic-sdk.mjs`:

```js
import Anthropic from "@anthropic-ai/sdk";
const client = new Anthropic({ defaultHeaders: { "Apostille-Tab": process.env.APOSTILLE_TAB } }); // reads ANTHROPIC_BASE_URL
const { data, response } = await client.messages
  .create({ model: "claude-haiku-5-5", max_tokens: 64, messages: [{ role: "user", content: "Is 7919 prime?" }] })
  .withResponse();
console.log(response.headers.get("apostille-id"));
```

Streaming works unchanged: the id arrives with the headers, the seal after the last byte.

## Anthropic SDK (Python)

`recipes/py/anthropic_sdk.py`:

```python
import anthropic, os
client = anthropic.Anthropic(default_headers={"Apostille-Tab": os.environ["APOSTILLE_TAB"]})
raw = client.messages.with_raw_response.create(model="claude-haiku-5-5", max_tokens=64,
                                               messages=[{"role": "user", "content": "Is 7919 prime?"}])
print(raw.headers.get("apostille-id"), raw.parse().content[0].text)
```

## OpenAI SDK (TypeScript and Python)

`recipes/js/openai-sdk.mjs` (Chat Completions and Responses) and `recipes/py/openai_sdk.py`:

```js
import OpenAI from "openai";
const client = new OpenAI({ defaultHeaders: { "Apostille-Tab": process.env.APOSTILLE_TAB } }); // reads OPENAI_BASE_URL
const { data, response } = await client.chat.completions
  .create({ model: "gpt-6-mini", messages: [{ role: "user", content: "Is 7919 prime?" }] })
  .withResponse();
```

## Vercel AI SDK

`recipes/js/vercel-ai-sdk.mjs`:

```js
import { generateText } from "ai";
import { createAnthropic } from "@ai-sdk/anthropic";
const anthropic = createAnthropic({ baseURL: "https://<gateway>/anthropic/v1", headers: { "Apostille-Tab": token } });
const r = await generateText({ model: anthropic("claude-haiku-5-5"), prompt: "Is 7919 prime?" });
console.log(r.response.headers["apostille-id"]);
```

## LangChain

`recipes/js/langchain.mjs` and `recipes/py/langchain_py.py`. In JavaScript, `receiptRecorder()` from the SDK collects the ids:

```js
import { ChatAnthropic } from "@langchain/anthropic";
import { receiptRecorder } from "@apostille-sol/sdk";
const rec = receiptRecorder();
const llm = new ChatAnthropic({ model: "claude-haiku-5-5", anthropicApiUrl: process.env.ANTHROPIC_BASE_URL,
  clientOptions: { fetch: rec.fetch, defaultHeaders: { "Apostille-Tab": token } } });
await llm.invoke("Is 7919 prime?");
console.log(rec.last().id);
```

Python: `ChatAnthropic(base_url=..., default_headers={"Apostille-Tab": token})`. LangChain Python does not expose response headers;
find your receipts with `GET /v1/receipts?tab=<your tab>`.

## LlamaIndex

`recipes/py/llamaindex.py`: `Anthropic(model=..., base_url=os.environ["ANTHROPIC_BASE_URL"], default_headers={"Apostille-Tab": token})`.

## Eliza

elizaOS `@elizaos/plugin-anthropic` 2.x reads `ANTHROPIC_BASE_URL` and expects `/v1` in it; it cannot add headers, so use the path form:

```sh
ANTHROPIC_BASE_URL=https://<gateway>/t/<token>/anthropic/v1
OPENAI_BASE_URL=https://<gateway>/t/<token>/openai/v1      # @elizaos/plugin-openai
```

Tested through the same client the plugin uses (`@ai-sdk/anthropic` with that base URL).

## Solana Agent Kit

`recipes/solana-agent-kit/apostille-plugin.mjs` is a Solana Agent Kit v2 plugin (`agent.use(apostille)`) with two actions:
`APOSTILLE_SEAL_CALL` (ask a model through the gateway, get the answer and its receipt) and `APOSTILLE_VERIFY_RECEIPT`. Config keys on
the agent: `APOSTILLE_GATEWAY`, `APOSTILLE_TAB`, `ANTHROPIC_API_KEY` or `OPENAI_API_KEY`, `APOSTILLE_SITE`, `APOSTILLE_PROGRAM_ID`.

## Tabs and tokens

A tab is an on-chain deposit that pays the per-call fee; holders of 1,000,000 $APOSTILLE seal for free inside a daily quota.
The gateway never sees your wallet: you open the tab once, then a throwaway session key signs short-lived tokens.

```sh
npx github:liakh10/apostille tab session                                  # ~/.config/apostille/session.json (chmod 600); prints the pubkey and its hash
npx github:liakh10/apostille tab open --owner <wallet> --id 0 --deposit <lamports> --cap <lamports>     # prints open_tab for your wallet to sign
npx github:liakh10/apostille tab token --tab <tab address> --expires <slot> --program-id <program id> --domain <cluster genesis hash>
npx github:liakh10/apostille tab reserve --payer fee-payer.json --rpc <rpc>                             # once after open or top-up (see below)
npx github:liakh10/apostille tab show <tab address> [--rpc <rpc>]        # deposit, settled, remaining, what each notary holds, calls
```

### The first paid call: reserve

A notary serves paid calls only inside what it has reserved of the tab's deposit on chain, so two notaries can never spend the same
lamports. Right after `open_tab` or `top_up` no reservation exists yet, and a paid call answers **402 with the header
`Apostille-Error: tab_reserve`** (nothing is sent to the provider). The fix is one transaction that any payer may send:

1. `GET <gateway>/reserve` with your tab token (`Apostille-Tab` header) returns the notary's signed cumulative reservation
   (`reserved`, `generation`, `reserve_sig`; `needed: false` when it already holds enough).
2. Send `reserve` with the Ed25519 instruction right before it. The SDK rebuilds the 131-byte message itself and checks the notary's
   signature before anything is sent.

```sh
npx github:liakh10/apostille tab reserve --payer fee-payer.json --rpc <rpc>       # sends it; without --payer it prints the two instructions
npx github:liakh10/apostille wrap --payer fee-payer.json --rpc <rpc> -- <command>  # does it before starting the command
```

```js
import { reservingFetch, payerSender, httpRpc } from "@apostille-sol/sdk";
const fetchWithReserve = reservingFetch({ gateway, tabToken, programId, domain, send: payerSender({ rpc: httpRpc(RPC), payerSecretKey }) });
const client = new Anthropic({ fetch: fetchWithReserve, defaultHeaders: { "Apostille-Tab": tabToken } });   // any SDK that takes a fetch
```

`reservingFetch` runs that round on a 402 `tab_reserve` and repeats the call once (`recipes/js/reserve.mjs`, tested against the real
gateway). `send` is any function that signs and sends instructions: a wallet adapter, web3.js, or `payerSender` with a fee-payer key.
The fee payer only pays the transaction fee: use a small dedicated key. With the gateway's defaults one reservation covers about 200
calls and the next step is offered when about 50 are left; the settler posts it together with its settles, so in steady state you do
nothing. The MCP
server does the same when `APOSTILLE_PAYER`, `APOSTILLE_RPC` and `APOSTILLE_DOMAIN` are set. `402 tab_empty` means the deposit is
used up or held by other notaries: top up.

### When the gateway refuses a call

The gateway refuses before anything goes to the provider, and names the reason in the `Apostille-Error` response header. Nothing was
sent upstream, so repeating is always safe; whether it helps depends on the reason:

| Status | `Apostille-Error` | Meaning | What to do |
|---|---|---|---|
| 402 | `tab_reserve` | this notary holds no unspent reservation on the tab | `GET /reserve`, send `reserve`, repeat (above) |
| 402 | `tab_daily_cap` | the tab's daily cap is used up, nothing more can be reserved today | **do not repeat today**: it clears on the next day (216,000 slots), or the owner raises the cap (`set_tab`) |
| 402 | `tab_empty` | the deposit is used up or held by other notaries | top up, then reserve |
| 402 | `unsettled` | too many unsettled calls on the tab | wait for the settle on chain (the settler posts it), then repeat |
| 503 | `posting_lag` | the notary's batches are behind on chain; no new promise is made until they land | repeat after `Retry-After` seconds |
| 503 | `notary_inactive`, `notary_status` | the notary is not active on chain, or its status cannot be read right now | repeat later; if it stays, use another notary's gateway |
| 503 | `clock_stale` | no fresh slot reading | repeat in a few seconds |

`reservingFetch` does exactly this: one reserve round for `tab_reserve`, a wait of `Retry-After` (or a short default) and up to two
repeats for the 503s (`maxRetries`, `maxRetryWaitMs`), and no repeat at all for `tab_daily_cap` and the rest, which come back to your
code. `gatewayRefusal(response)` returns `{ status, code, action, retryAfterMs }` with `action` one of `reserve`, `retry`, `wait_day`,
`top_up`, `settle`, `fail`.

```js
import { reservingFetch, gatewayRefusal } from "@apostille-sol/sdk";
const res = await reservingFetch({ gateway, tabToken, programId, domain, send })(url, init);
const refusal = gatewayRefusal(res);          // null when the call went through
if (refusal?.action === "wait_day") stopUntilTomorrow();
```

### Token bytes

Token bytes: `base64url(tab ‖ session_pubkey ‖ u64 expires_slot ‖ signature)`, the signature over
`"APOSTILLE-TAB-2" ‖ program_id ‖ domain ‖ tab ‖ session_pubkey ‖ expires_slot` (domain = the cluster's genesis hash), so a token
works on one deployment and one cluster only. Several notaries can serve one tab (up to four), each inside the part of the
deposit it has reserved.

## Verify with the SDK

```js
import { ApostilleClient, verifyBundle } from "@apostille-sol/sdk";
const client = new ApostilleClient({ api: "https://<site>/v1", programId: PROGRAM_ID, domain: MAINNET_DOMAIN });
const r = await client.verify(id, { salt, request, response });   // fetch, then check everything locally
console.log(r.ok, r.level, r.checks);
```

What `verifyBundle` checks, with no network: the receipt bytes, the leaf, the notary's promise (bound to the program id, the
cluster, the notary, the batch place and the issue slot), the RFC 9162 path into the batch root, the notary's signed head, an epoch proof when present, and,
with your salt, the request and response commits. Levels: `promised` → `included` (only for a root the notary signed or you pinned) →
`epoch`. The grade is `unverified` offline: the registered grade comes from the Notary account (the receipt page and `verify` by CPI read
it). A receipt proves what a provider's API endpoint returned for a request and a model string in a slot window. It does not prove
which weights ran.

## CLI

```sh
npx github:liakh10/apostille verify <id | bundle.json> [--salt <hex> --request req.json --response res.json] [--json]   # exit 0 valid, 1 invalid
npx github:liakh10/apostille receipt <id> · stats · census --window day|week|all
```

## MCP

```sh
claude mcp add apostille -- npx -y github:liakh10/apostille mcp          # stdio; seal_call needs APOSTILLE_GATEWAY, APOSTILLE_TAB and your provider key
```

Hosted, read-only: `https://<site>/mcp` (Streamable HTTP). Tools: `verify_receipt`, `get_receipt`, `seal_call`, `my_tab`,
`register_feed`, `get_stats`, `model_census`. The hosted server holds no keys, so it lists the read tools only. The Claude skill
(`skill/apostille.zip`) tells an agent to seal every answer it will post and to attach the receipt link.

## Verify by CPI

Any Solana program can require a sealed answer inside its own transaction. The stable interface is the return data of two read-only
instructions, read with `get_return_data` after checking that its program id is Apostille's:

- `apostille::verify(receipt, batch_proof, epoch_proof?)` → **VerifyResult version 2**, 401 bytes at fixed offsets: the leaf, the
  notary's registered grade, the notary (key, index, status, faulted, fault seq), the batch (seq, size, after and before slots), the
  witnesses (count, bonds, cosigner indexes), hashes of both model strings, both commits, token usage, the tab and the flags.
- `apostille::notary_status()` (one account: the Notary PDA) → **NotaryStatus version 1**, 79 bytes: grade, status, faulted, fault seq.
  A receipt is void when `batch_seq >= fault_seq`; ask again whenever a later decision depends on it.

Check `version` first; later versions only append fields. Never read the offsets of Apostille's accounts from another program. In
TypeScript the same bytes decode with `decodeVerifyResult` and `decodeNotaryStatus` (simulate `verifyIx` / `notaryStatusIx`, then
`returnDataOf`).

Checklist for consumers: hard-code the Apostille program id; check the return data's program id and version; compare
`request_commit` with the question you fixed and `model_reported_hash` with the model you require; take the grade, the witness count and
the faulted flag from the return data, never from the receipt you passed; keep a nullifier if one receipt must not pay twice. Three
open examples: a bounty that pays only the first sealed answer to its question and only if it is the expected verdict
(`program/programs/consumer`), an agent treasury that spends only on a sealed decision (`examples/programs/treasury`), and a question
resolver that takes the earliest published sealed answer (anyone can show an earlier receipt, with or without its text) and drops
it if its notary is faulted inside the challenge window (`examples/programs/resolver`). If a decision must not depend on who chooses
to reveal an answer, count only receipts with the `published` flag, as the resolver does, and do not skip receipts flagged
`upstream_error`: the gateway sets that flag on every incomplete answer, also when the caller cuts its own stream, so skipping them
lets a caller throw away the samples it dislikes. Treat an incomplete answer as an answer that is unclear.

## Public API

`GET /v1/stats`, `/v1/receipts`, `/v1/receipts/{id}`, `/v1/proof/{id}`, `/v1/census`, `/v1/batches`, `/v1/batches/{notary}/{seq}`,
`/v1/notaries`, `/v1/witnesses`, `/v1/programs`, `/v1/tabs/{address}`, `/v1/feeds` (and `POST` with your tab token), `/v1/status`.
OpenAPI 3.1: `/v1/openapi.json`. Nothing in it needs to be trusted: every receipt it returns verifies offline.
