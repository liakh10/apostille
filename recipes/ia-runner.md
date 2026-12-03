# Recipe: a raw-HTTPS agent runner (Internal Affairs)

How a runner that calls providers with plain `fetch` (no SDK) seals every turn and keeps the receipt next to the exchange. The code is
Internal Affairs' runner (`ia/adapters/apostille.mjs`, repo liakh10/ia); this page is the integration pattern.

## Settings
| env | meaning |
|---|---|
| `IA_APOSTILLE_BASE` | the gateway base URL; unset = direct calls, nothing changes |
| `IA_APOSTILLE_TAB` | a tab token (TAB-2: bound to the program id and the cluster domain), sent as `Apostille-Tab` (a lab gateway with `APOSTILLE_OPEN=1` needs none) |

## Before the first call: the reservation
A notary serves a tab's paid calls only inside what it has reserved of the deposit on chain. The runner holds no Solana key for this,
so the operator does it once after opening or topping up the tab (the settler keeps it topped up afterwards):
```js
import { ensureReserve, payerSender, httpRpc } from "@apostille-sol/sdk";
await ensureReserve({ gateway: base, tabToken, programId: PROGRAM_ID, domain: DOMAIN,   // the offer is rebuilt and checked before sending
  send: payerSender({ rpc: httpRpc(RPC), payerSecretKey }) });                        // any fee payer; or: npx github:liakh10/apostille tab reserve
```
Without it the gateway answers 402 with `Apostille-Error: tab_reserve` and sends nothing upstream; the runner does not repeat such a
call, it fails the turn with the code in the message (`anthropic 402 [apostille tab_reserve: …]`).

## What changes per call
1. The URL: the provider's sealed route on the gateway, same body bytes, same provider key header.

   | provider | direct | through the gateway |
   |---|---|---|
   | Anthropic | `https://api.anthropic.com/v1/messages` | `<base>/anthropic/v1/messages` |
   | OpenAI | `https://api.openai.com/v1/chat/completions` | `<base>/openai/v1/chat/completions` |
   | xAI | `https://api.x.ai/v1/chat/completions` | `<base>/xai/v1/chat/completions` |
   | OpenRouter | `https://openrouter.ai/api/v1/chat/completions` | `<base>/openrouter/v1/chat/completions` |
   | Google | `…/v1beta/models/<m>:generateContent` | `<base>/google/v1beta/models/<m>:generateContent` |

   A provider without a sealed route (e.g. another AI gateway) is refused while the base is set, so no turn leaves unsealed by accident.
2. After a 2xx: read `Apostille-Id` and `Apostille-Salt` (missing id = not sealed = error), then `GET <base>/r/<id>` for `receipt_hex`,
   `leaf`, `promise_sig`, `issue_slot`, `seq`, `index`, `notary`, `program_id`, `domain`. Store them with the turn.
3. Keep the exact request body and the parsed answer in the same record. Then the record alone rebuilds both committed envelopes
   (CONTRACT §4):
   ```js
   request  = { v: 1, provider, endpoint, model, headers: { "anthropic-version": "2023-06-01" } /* Anthropic only */, query: {}, body: requestBody /* minus stream */ }
   response = { v: 1, status: 200, body: answer }
   ```

## Verify
```js
import * as sdk from "@apostille-sol/sdk";
const pin = { programId: PROGRAM_ID, domain: DOMAIN };   // yours, never the file's: the cluster genesis hash (sdk.MAINNET_DOMAIN on mainnet)
const b = sdk.toBundle({ ...stored, head: null, proof: null }, PROGRAM_ID, DOMAIN);         // from the transcript alone
await sdk.verifyBundle(b, { ...pin, reveal: { salt, request, response } });                 // level "promised", both commits checked
const view = await (await fetch(`${base}/r/${id}`)).json();                                // after the batch closes
await sdk.verifyBundle(sdk.toBundle(view, PROGRAM_ID, DOMAIN), { ...pin, reveal });         // level "included" (signed head + proof)
```
A promise or a head signed for one cluster does not verify under another domain (the test checks that too).

## Tested
`zsh ia/runner/test/sealed.sh`: one local validator with the program's quick build next to IA's; config with that chain's genesis hash
as the domain, a Grade B lab notary proposed and activated, a tab opened on chain with a session-key token, the gateway reading tabs
from the chain; a probe call is refused with 402 `tab_reserve`, `ensureReserve` submits the notary's signed reservation, then IA's full
local round runs with real `claude-haiku-5-5` calls. Every assistant turn's receipt is verified offline with program id and domain
pinned (leaf, promise, both commits from the transcript), then in the signed head, then against the batch files (root over
`leaves.bin`). Local only; nothing here is a production claim.
