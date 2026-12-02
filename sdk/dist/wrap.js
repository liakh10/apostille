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
};
function base(gateway, tabToken, mode) {
    const g = gateway.replace(/\/+$/, "");
    return mode === "path" && tabToken ? `${g}/t/${tabToken}` : g;
}
/**
 * The env vars for a child process. Provider keys are not touched: they stay whatever the caller already has.
 *  - Anthropic SDKs and Claude Code read ANTHROPIC_BASE_URL; Claude Code also reads ANTHROPIC_CUSTOM_HEADERS ("Name: value" lines).
 *  - OpenAI SDKs read OPENAI_BASE_URL (Python and TS); some older tools read OPENAI_API_BASE.
 *  - Headers for OpenAI-style clients cannot come from env, so `mode: "path"` is the default for them when a token is given.
 */
export function wrapEnv(opts = {}) {
    const gateway = opts.gateway ?? DEFAULT_GATEWAY;
    const providers = opts.providers ?? Object.keys(ROUTES);
    const headerMode = (opts.mode ?? "header") === "header";
    const env = { APOSTILLE_GATEWAY: gateway.replace(/\/+$/, "") };
    const headers = [];
    if (opts.tabToken) {
        env.APOSTILLE_TAB = opts.tabToken;
        if (headerMode)
            headers.push(`Apostille-Tab: ${opts.tabToken}`);
    }
    if (opts.publish)
        headers.push("Apostille-Publish: 1");
    // header-capable client (Claude Code): header form; everyone else: the path form carries the token
    const hdrBase = base(gateway, opts.tabToken, headerMode ? "header" : "path");
    const pathBase = base(gateway, opts.tabToken, "path");
    if (providers.includes("anthropic")) {
        env.ANTHROPIC_BASE_URL = hdrBase + ROUTES.anthropic;
        if (headers.length)
            env.ANTHROPIC_CUSTOM_HEADERS = headers.join("\n");
    }
    if (providers.includes("openai")) {
        env.OPENAI_BASE_URL = pathBase + ROUTES.openai;
        env.OPENAI_API_BASE = env.OPENAI_BASE_URL;
    }
    if (providers.includes("google"))
        env.GOOGLE_GEMINI_BASE_URL = pathBase + ROUTES.google;
    if (providers.includes("xai"))
        env.XAI_BASE_URL = pathBase + ROUTES.xai;
    if (providers.includes("openrouter"))
        env.OPENROUTER_BASE_URL = pathBase + ROUTES.openrouter;
    return env;
}
/** `export X=…` lines for a shell (values single-quoted). */
export function shellExports(env) {
    const q = (v) => `'${v.replace(/'/g, `'\\''`)}'`;
    return Object.entries(env).map(([k, v]) => `export ${k}=${q(v)}`).join("\n");
}
/** Parse the `Apostille-*` response headers a gateway adds (case-insensitive; Headers, Map or plain object). */
export function readApostilleHeaders(h) {
    const get = (n) => {
        if (typeof h.get === "function")
            return h.get(n);
        const k = Object.keys(h).find((x) => x.toLowerCase() === n.toLowerCase());
        const v = k ? h[k] : undefined;
        return Array.isArray(v) ? v[0] ?? null : v ?? null;
    };
    return { id: get("apostille-id"), receiptUrl: get("apostille-receipt"), salt: get("apostille-salt"), promise: get("apostille-promise") };
}
/**
 * A fetch that records the Apostille headers of every response: pass `recorder.fetch` to any SDK that accepts a custom fetch
 * (Anthropic, OpenAI, Vercel AI SDK, LangChain) and read `recorder.calls` afterwards. Bodies and keys are never touched.
 */
export function receiptRecorder(base = fetch) {
    const calls = [];
    const f = (async (input, init) => {
        const res = await base(input, init);
        const h = readApostilleHeaders(res.headers);
        if (h.id)
            calls.push({ id: h.id, salt: h.salt, url: typeof input === "string" ? input : input?.url ?? String(input), status: res.status, receipt: h.receiptUrl });
        return res;
    });
    return { fetch: f, calls, last: () => calls[calls.length - 1] };
}
