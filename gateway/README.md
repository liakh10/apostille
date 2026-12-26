# @apostille/gateway

The base URL that seals every model call. Keep your provider key; change one setting; every answer comes back byte for byte with an
Apostille receipt (CONTRACT §3, §4, §8). No dependencies: the whole gateway is `bin/` + `src/`, which is exactly the app layer of the
measured enclave image (`../enclave/`).

## Use it (tested recipes)
Each recipe below ran against a live gateway with real Claude Haiku 5.5 calls (`test/live/live.mjs`), every receipt verified.

| client | setting |
|---|---|
| Claude Code | `ANTHROPIC_BASE_URL=https://api.<domain>` and `ANTHROPIC_CUSTOM_HEADERS="Apostille-Tab: <token>"` (newline-separated for more headers, e.g. `Apostille-Publish: 1`) |
| Anthropic SDK (TS/Py) | `new Anthropic({ baseURL: "https://api.<domain>", defaultHeaders: { "Apostille-Tab": token } })` or `ANTHROPIC_BASE_URL` |
| OpenAI SDK | `new OpenAI({ baseURL: "https://api.<domain>/openai/v1" })`; Claude through OpenAI's shape: `.../anthropic/v1`; also `/google/v1beta/openai`, `/xai/v1`, `/openrouter/v1` |
| Vercel AI SDK | `createAnthropic({ baseURL: "https://api.<domain>/anthropic/v1", headers: { "Apostille-Tab": token } })`; `createOpenAICompatible({ baseURL: ".../anthropic/v1" })` |
| no custom headers | put the tab in the path: `https://api.<domain>/t/<token>/openai/v1` |

A tab pays per call from a prepaid deposit. A notary serves a tab only inside what it has reserved of that deposit on chain: once, and
again when it runs low, `GET /reserve` (with the tab token) returns the notary's signed reservation and anyone submits the program's
`reserve` with it (the tab owner after opening the tab, then whoever settles). Without it a call answers 402 `tab_reserve`.

The receipt id arrives as `Apostille-Id` before the first byte; buffered answers carry the seal in headers, streams in HTTP trailers,
and every receipt is at `GET /r/<id>`. `Apostille-Salt` (your salt, 64 hex) and `Apostille-Publish: 1` are optional request headers.

## Run it
```sh
node scripts/make-keys.mjs                      # lab notary key -> ~/.config/apostille/notary-lab.json (public key printed only)
APOSTILLE_LAB=1 APOSTILLE_OPEN=1 node bin/gateway.mjs   # Grade B lab on 127.0.0.1:5891, clock from 127.0.0.1:42899
```
| env | meaning |
|---|---|
| `APOSTILLE_GRADE` | `B` (key file, default) or `A` (key born in the TDX CVM, quote from dstack) |
| `APOSTILLE_PROGRAM_ID`, `APOSTILLE_NOTARY_KEY` | program (signed into promises, heads, tokens, settles); Grade B key file |
| `APOSTILLE_RPCS`, `APOSTILLE_MIN_RPCS` | clock RPCs (comma list) and how many must agree within 2 slots (2; lab 1) |
| `APOSTILLE_DATA` | log store root (`log/.data`); per notary `<seq>/{leaves,receipts,promises,issue,ids}.bin`, `head.json` |
| `APOSTILLE_TABS` | `chain` (Tab + Holder, the notary's own status and the program's fee/day params by getAccountInfo; a notary that is not active on chain seals nothing) or the lab file `APOSTILLE_TABS_FILE` |
| `APOSTILLE_RESERVE_CALLS`, `APOSTILLE_RESERVE_LOW_CALLS` | the largest reservation step of a tab's deposit (200 calls; a step is at most a quarter of the tab's free calls) and the most room below which the notary asks for the next (50); see `GET /reserve` |
| `APOSTILLE_LAG_SOFT_SLOTS`, `APOSTILLE_LAG_HARD_SLOTS` | backpressure on posting lag: past 300 slots calls that settle nothing on chain (x402, exempt, open) get 503 `posting_lag`, past 450 every call |
| `APOSTILLE_DOMAIN` | the cluster's genesis hash (default: read from the RPCs, which must agree) |
| `APOSTILLE_OPEN` | lab only: calls without a tab |
| `APOSTILLE_X402_*` | x402 `upto` (PAY_TO, PAY_TO_ACCOUNT, MINT, PRICE, SETTLER_KEY, NETWORK) |
| `APOSTILLE_BUDGET_USD` | lab only: our own real calls pass the budget guard (Haiku 5.5 only, ledger `_x/flagship3/MODEL_LEDGER.tsv`) |

## Tests
`npm test` (mocks, no money): units, every route buffered and streamed, program vectors byte for byte, canonicalisation vectors, Grade A
boot against a mock dstack, and the key-leak test (heap snapshot, logs, data). `node test/live/live.mjs --paid --latency 5` spends about $0.002
on Haiku 5.5. `node test/bench.mjs` measures the added latency against the mock. `npm run test:chain` runs x402 `upto` and the tab reservations
(two notaries, one tab) on a local validator with the program's quick build.
