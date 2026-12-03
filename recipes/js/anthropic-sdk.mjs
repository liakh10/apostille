// Recipe: Anthropic TypeScript/JavaScript SDK. Nothing Apostille-specific in the code: the SDK reads ANTHROPIC_BASE_URL.
//   npx github:liakh10/apostille wrap --gateway https://<gateway> --tab <token> -- node anthropic-sdk.mjs
// or set ANTHROPIC_BASE_URL=https://<gateway>/anthropic yourself and pass the tab in a header (below).
import Anthropic from "@anthropic-ai/sdk";

const client = new Anthropic({
  // apiKey: process.env.ANTHROPIC_API_KEY (your own key; it passes through the sealed proxy and is never stored)
  defaultHeaders: process.env.APOSTILLE_TAB ? { "Apostille-Tab": process.env.APOSTILLE_TAB } : undefined,
});

const model = process.env.RECIPE_MODEL ?? "claude-haiku-5-5";
const { data, response } = await client.messages
  .create({ model, max_tokens: 64, messages: [{ role: "user", content: "Is 7919 prime? Answer in one word." }] })
  .withResponse();
const text = data.content.filter((b) => b.type === "text").map((b) => b.text).join("");

// streaming works the same way; the receipt id arrives with the headers, the seal after the last byte
const stream = client.messages.stream({ model, max_tokens: 64, messages: [{ role: "user", content: "Say ink." }] });
let streamed = "";
stream.on("text", (t) => (streamed += t));
const final = await stream.finalMessage();
const streamId = (await stream.withResponse()).response.headers.get("apostille-id");

console.log(JSON.stringify({ recipe: "anthropic-sdk", text, id: response.headers.get("apostille-id"), stream_id: streamId, streamed: streamed.length > 0 || final.content.length > 0 }));
