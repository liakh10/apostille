/**
 * `wrap`: the environment that points every common AI client at the gateway. One function, used by the CLI
 * (`apostille wrap -- <command>`), by recipes and by anyone who prefers to set the variables by hand.
 */
export const DEFAULT_GATEWAY = "https://api.apostille.example";

/** Gateway route prefixes (SPEC §6). Clients append their own paths (`/v1/messages`, `/chat/completions`, …). */
export const ROUTES = {
  anthropic: "/anthropic",
  openai: "/openai/v1",
  google: "/google",
  xai: "/xai/v1",
  openrouter: "/openrouter/v1",
} as const;
export type Provider = keyof typeof ROUTES;

export interface WrapOptions {
  /** gateway origin, e.g. http://127.0.0.1:5891 */
  gateway?: string;
  /** a tab token (see token.ts); omitted for x402 or holder-exempt flows that send their own header */
  tabToken?: string;
  /** "header" sends `Apostille-Tab` (default where the client supports custom headers); "path" puts the token in the URL */
  mode?: "header" | "path";
  /** opt in to publishing plaintext to the Register for every call */
  publish?: boolean;
  providers?: Provider[];
}

function base(gateway: string, tabToken: string | undefined, mode: "header" | "path"): string {
  const g = gateway.replace(/\/+$/, "");
  return mode === "path" && tabToken ? `${g}/t/${tabToken}` : g;
}

/**
 * The env vars for a child process. Provider keys are not touched: they stay whatever the caller already has.
 *  - Anthropic SDKs and Claude Code read ANTHROPIC_BASE_URL; Claude Code also reads ANTHROPIC_CUSTOM_HEADERS ("Name: value" lines).
 *  - OpenAI SDKs read OPENAI_BASE_URL (Python and TS); some older tools read OPENAI_API_BASE.
 *  - Headers for OpenAI-style clients cannot come from env, so `mode: "path"` is the default for them when a token is given.
 */
export function wrapEnv(opts: WrapOptions = {}): Record<string, string> {
  const gateway = opts.gateway ?? DEFAULT_GATEWAY;
  const providers = opts.providers ?? (Object.keys(ROUTES) as Provider[]);
  const headerMode = (opts.mode ?? "header") === "header";
  const env: Record<string, string> = { APOSTILLE_GATEWAY: gateway.replace(/\/+$/, "") };
  const headers: string[] = [];
  if (opts.tabToken) {
    env.APOSTILLE_TAB = opts.tabToken;
    if (headerMode) headers.push(`Apostille-Tab: ${opts.tabToken}`);
  }
  if (opts.publish) headers.push("Apostille-Publish: 1");
  // header-capable client (Claude Code): header form; everyone else: the path form carries the token
  const hdrBase = base(gateway, opts.tabToken, headerMode ? "header" : "path");
  const pathBase = base(gateway, opts.tabToken, "path");
  if (providers.includes("anthropic")) {
    env.ANTHROPIC_BASE_URL = hdrBase + ROUTES.anthropic;
    if (headers.length) env.ANTHROPIC_CUSTOM_HEADERS = headers.join("\n");
  }
  if (providers.includes("openai")) {
    env.OPENAI_BASE_URL = pathBase + ROUTES.openai;
    env.OPENAI_API_BASE = env.OPENAI_BASE_URL;
  }
  if (providers.includes("google")) env.GOOGLE_GEMINI_BASE_URL = pathBase + ROUTES.google;
  if (providers.includes("xai")) env.XAI_BASE_URL = pathBase + ROUTES.xai;
  if (providers.includes("openrouter")) env.OPENROUTER_BASE_URL = pathBase + ROUTES.openrouter;
  return env;
}

/** `export X=…` lines for a shell (values single-quoted). */
export function shellExports(env: Record<string, string>): string {
  const q = (v: string) => `'${v.replace(/'/g, `'\\''`)}'`;
  return Object.entries(env).map(([k, v]) => `export ${k}=${q(v)}`).join("\n");
}

/** Parse the `Apostille-*` response headers a gateway adds (case-insensitive; Headers, Map or plain object). */
export function readApostilleHeaders(h: { get(name: string): string | null } | Record<string, string | string[] | undefined>): { id: string | null; receiptUrl: string | null; salt: string | null; promise: string | null } {
  const get = (n: string): string | null => {
    if (typeof (h as any).get === "function") return (h as any).get(n);
    const k = Object.keys(h).find((x) => x.toLowerCase() === n.toLowerCase());
    const v = k ? (h as any)[k] : undefined;
    return Array.isArray(v) ? v[0] ?? null : v ?? null;
  };
  return { id: get("apostille-id"), receiptUrl: get("apostille-receipt"), salt: get("apostille-salt"), promise: get("apostille-promise") };
}

export interface SealedCall {
  id: string;
  salt: string | null;
  url: string;
  status: number;
  receipt: string | null;
}

/**
 * A fetch that records the Apostille headers of every response: pass `recorder.fetch` to any SDK that accepts a custom fetch
 * (Anthropic, OpenAI, Vercel AI SDK, LangChain) and read `recorder.calls` afterwards. Bodies and keys are never touched.
 */
export function receiptRecorder(base: typeof fetch = fetch): { fetch: typeof fetch; calls: SealedCall[]; last(): SealedCall | undefined } {
  const calls: SealedCall[] = [];
  const f = (async (input: any, init?: any) => {
    const res = await base(input, init);
    const h = readApostilleHeaders(res.headers);
    if (h.id) calls.push({ id: h.id, salt: h.salt, url: typeof input === "string" ? input : input?.url ?? String(input), status: res.status, receipt: h.receiptUrl });
    return res;
  }) as typeof fetch;
  return { fetch: f, calls, last: () => calls[calls.length - 1] };
}
