# Recipes

Each file is a working integration; `npm test` runs every one against a real local gateway (Grade B lab, the gateway's mock
provider, a mock RPC clock), with a funded local tab and a session-key token, and checks each `Apostille-Id` with the Apostille SDK:
first as a promise, then, after the batch closes, inside the notary's signed head. No real provider is called; keys are dummies.

| recipe | file |
|---|---|
| Anthropic SDK (JS, plus streaming) | `js/anthropic-sdk.mjs` |
| OpenAI SDK (JS, Chat Completions + Responses) | `js/openai-sdk.mjs` |
| Vercel AI SDK | `js/vercel-ai-sdk.mjs` |
| LangChain.js (with `receiptRecorder`) | `js/langchain.mjs` |
| Anthropic SDK (Python) | `py/anthropic_sdk.py` |
| OpenAI SDK (Python) | `py/openai_sdk.py` |
| LlamaIndex (Python) | `py/llamaindex.py` |
| LangChain (Python) | `py/langchain_py.py` |
| First paid call on a fresh tab: 402 `tab_reserve` → reserve on chain → repeat (`reservingFetch` + `payerSender`) | `js/reserve.mjs` |
| Claude Code env, Cursor path token | in `test/recipes.test.mjs` |
| Eliza (`@elizaos/plugin-anthropic` 2.x settings) | in `test/recipes.test.mjs` |
| Solana Agent Kit v2 plugin | `solana-agent-kit/apostille-plugin.mjs` |

Setup: `npm install` (Node 20; ai 6.x, openai 6.x, @langchain/openai 1.5.x are the newest lines that support Node 20) and
`python3 -m venv .venv && .venv/bin/pip install -r requirements.txt`. The Python recipes are skipped when `.venv` is missing.

Live (paid, not in `npm test`): `APOSTILLE_LIVE=1 node live.mjs` runs the Anthropic JS and Python recipes through a local gateway with the
real upstream and the lab budget guard (cheapest exact model, ledger `_x/flagship3/MODEL_LEDGER.tsv`, agent `devx`). 2026-12-02: 3 real
claude-haiku-5-5 calls, each receipt verified to the signed head, $0.000076.
