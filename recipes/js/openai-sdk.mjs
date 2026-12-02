// Recipe: OpenAI JavaScript SDK (Chat Completions and Responses). The SDK reads OPENAI_BASE_URL.
//   OPENAI_BASE_URL=https://api.apostille.ai/openai/v1   (or the /t/<token>/openai/v1 form when you cannot add headers)
import OpenAI from "openai";

const client = new OpenAI({
  defaultHeaders: process.env.APOSTILLE_TAB ? { "Apostille-Tab": process.env.APOSTILLE_TAB } : undefined,
});
const model = process.env.RECIPE_OPENAI_MODEL ?? "gpt-6-mini";

const { data, response } = await client.chat.completions
  .create({ model, max_tokens: 32, messages: [{ role: "user", content: "Is 7919 prime? One word." }] })
  .withResponse();

const r2 = await client.responses.create({ model, input: "Say ink.", max_output_tokens: 16 }).withResponse();

console.log(JSON.stringify({ recipe: "openai-sdk", text: data.choices[0].message.content, id: response.headers.get("apostille-id"), responses_id: r2.response.headers.get("apostille-id") }));
