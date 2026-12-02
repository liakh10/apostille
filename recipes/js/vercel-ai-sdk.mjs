// Recipe: Vercel AI SDK. The provider's baseURL includes /v1; the receipt id is in the response headers.
import { generateText } from "ai";
import { createAnthropic } from "@ai-sdk/anthropic";
import { createOpenAI } from "@ai-sdk/openai";

const headers = process.env.APOSTILLE_TAB ? { "Apostille-Tab": process.env.APOSTILLE_TAB } : undefined;
const anthropic = createAnthropic({ baseURL: `${process.env.ANTHROPIC_BASE_URL}/v1`, headers });
const openai = createOpenAI({ baseURL: process.env.OPENAI_BASE_URL, headers });

const a = await generateText({ model: anthropic(process.env.RECIPE_MODEL ?? "claude-haiku-5-5"), prompt: "Is 7919 prime? One word.", maxOutputTokens: 32 });
const o = await generateText({ model: openai.chat(process.env.RECIPE_OPENAI_MODEL ?? "gpt-6-mini"), prompt: "Say ink.", maxOutputTokens: 16 });

console.log(JSON.stringify({ recipe: "vercel-ai-sdk", text: a.text, id: a.response.headers?.["apostille-id"], openai_id: o.response.headers?.["apostille-id"] }));
