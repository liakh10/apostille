# Recipe: a raw-HTTPS agent runner (Internal Affairs)

How a runner that calls providers with plain `fetch` (no SDK) seals every turn and keeps the receipt next to the exchange. The code is
Internal Affairs' runner (`ia/adapters/apostille.mjs`, repo liakh10/ia); this page is the integration pattern.

## Settings
| env | meaning |
|---|---|
| `IA_APOSTILLE_BASE` | the gateway base URL; unset = direct calls, nothing changes |
| `IA_APOSTILLE_TAB` | a tab token, sent as `Apostille-Tab` (a lab gateway with `APOSTILLE_OPEN=1` needs none) |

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
   `leaf`, `promise_sig`, `issue_slot`, `seq`, `index`, `notary`, `program_id`. Store them with the turn.
3. Keep the exact request body and the parsed answer in the same record. Then the record alone rebuilds both committed envelopes
   (CONTRACT §4):
   ```js
   request  = { v: 1, provider, endpoint, model, headers: { "anthropic-version": "2023-06-01" } /* Anthropic only */, query: {}, body: requestBody /* minus stream */ }
   response = { v: 1, status: 200, body: answer }
   ```

## Verify
```js
import * as sdk from "@apostille-sol/sdk";
const b = sdk.toBundle({ ...stored, head: null, proof: null }, PROGRAM_ID);           // from the transcript alone
await sdk.verifyBundle(b, { programId: PROGRAM_ID, reveal: { salt, request, response } }); // level "promised", both commits checked
const view = await (await fetch(`${base}/r/${id}`)).json();                            // after the batch closes
await sdk.verifyBundle(sdk.toBundle(view, PROGRAM_ID), { programId: PROGRAM_ID, reveal }); // level "included" (signed head + proof)
```

## Tested
`zsh ia/runner/test/sealed.sh`: the Apostille gateway on its own local validator (Grade B lab key made for the run, a lab tab and
session-key token), then IA's full local round with real `claude-haiku-5-5` calls; every assistant turn's receipt verified offline
(leaf, promise, both commits from the transcript), then in the signed head, then against the batch files (root over `leaves.bin`).
Local only; nothing here is a production claim.
