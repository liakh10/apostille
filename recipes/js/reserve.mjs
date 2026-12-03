// Recipe: the first paid call on a fresh (or topped-up) tab.
// A notary serves paid calls only inside what it has reserved of the tab's deposit on chain. Until its reservation is there, the
// gateway answers 402 with the header `Apostille-Error: tab_reserve` and sends nothing to the provider. The fix is one transaction that
// any payer may send: the notary's signed reservation from `GET /reserve`. Two ways:
//   up front   npx github:liakh10/apostille tab reserve --payer fee-payer.json --rpc <rpc>      (or `apostille wrap --payer … --rpc … -- <command>`)
//   in code    reservingFetch: on a 402 tab_reserve it fetches the offer, checks it, sends it, and repeats the call once (below).
//              The same fetch waits out the gateway's 503 "repeat later" answers (posting_lag with Retry-After, notary_inactive,
//              notary_status) and never repeats a 402 tab_daily_cap (that clears on the next day); see gatewayRefusal(response).
// The fee payer only pays the transaction fee: use a small dedicated key, never a wallet that holds funds.
import fs from "node:fs";
import Anthropic from "@anthropic-ai/sdk";
import { reservingFetch, payerSender, httpRpc } from "../../sdk/dist/index.js"; // in your project: from "@apostille-sol/sdk"

const reserved = [];
const fetchWithReserve = reservingFetch({
  gateway: process.env.APOSTILLE_GATEWAY,
  tabToken: process.env.APOSTILLE_TAB,
  programId: process.env.APOSTILLE_PROGRAM_ID,
  domain: process.env.APOSTILLE_DOMAIN, // the cluster's genesis hash
  send: payerSender({ rpc: httpRpc(process.env.APOSTILLE_RPC), payerSecretKey: Uint8Array.from(JSON.parse(fs.readFileSync(process.env.APOSTILLE_PAYER, "utf8"))) }),
  onReserve: (r) => reserved.push({ sent: r.sent, added: r.offer.added ?? null, notary: r.offer.notary }),
});

const client = new Anthropic({ fetch: fetchWithReserve, maxRetries: 0, defaultHeaders: { "Apostille-Tab": process.env.APOSTILLE_TAB } }); // reads ANTHROPIC_BASE_URL
const { data, response } = await client.messages
  .create({ model: process.env.RECIPE_MODEL ?? "claude-haiku-5-5", max_tokens: 64, messages: [{ role: "user", content: "Is 7919 prime? Answer in one word." }] })
  .withResponse();

console.log(JSON.stringify({ recipe: "reserve", text: data.content.filter((b) => b.type === "text").map((b) => b.text).join(""), id: response.headers.get("apostille-id"), reserved }));
