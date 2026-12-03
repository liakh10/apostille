// Recipe: LangChain.js. ChatAnthropic takes the gateway as anthropicApiUrl; a recording fetch from the Apostille SDK collects receipt ids.
import { ChatAnthropic } from "@langchain/anthropic";
import { ChatOpenAI } from "@langchain/openai";
import { receiptRecorder } from "../../sdk/dist/index.js"; // in your project: import { receiptRecorder } from "@apostille-sol/sdk"

const rec = receiptRecorder();
const headers = process.env.APOSTILLE_TAB ? { "Apostille-Tab": process.env.APOSTILLE_TAB } : undefined;
const claude = new ChatAnthropic({
  model: process.env.RECIPE_MODEL ?? "claude-haiku-5-5",
  maxTokens: 32,
  anthropicApiUrl: process.env.ANTHROPIC_BASE_URL,
  clientOptions: { fetch: rec.fetch, defaultHeaders: headers },
});
const gpt = new ChatOpenAI({
  model: process.env.RECIPE_OPENAI_MODEL ?? "gpt-6-mini",
  maxTokens: 16,
  configuration: { baseURL: process.env.OPENAI_BASE_URL, fetch: rec.fetch, defaultHeaders: headers },
});

const a = await claude.invoke("Is 7919 prime? One word.");
const o = await gpt.invoke("Say ink.");
console.log(JSON.stringify({ recipe: "langchain", text: typeof a.content === "string" ? a.content : a.content.map((c) => c.text ?? "").join(""), id: rec.calls[0]?.id, openai_id: rec.calls[1]?.id, ok: !!o }));
