/**
 * `wrap`: the environment that points every common AI client at the gateway. One function, used by the CLI
 * (`apostille wrap -- <command>`), by recipes and by anyone who prefers to set the variables by hand.
 */
export declare const DEFAULT_GATEWAY = "https://api.apostille.example";
/** Gateway route prefixes (SPEC §6). Clients append their own paths (`/v1/messages`, `/chat/completions`, …). */
export declare const ROUTES: {
    readonly anthropic: "/anthropic";
    readonly openai: "/openai/v1";
    readonly google: "/google";
    readonly xai: "/xai/v1";
    readonly openrouter: "/openrouter/v1";
};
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
/**
 * The env vars for a child process. Provider keys are not touched: they stay whatever the caller already has.
 *  - Anthropic SDKs and Claude Code read ANTHROPIC_BASE_URL; Claude Code also reads ANTHROPIC_CUSTOM_HEADERS ("Name: value" lines).
 *  - OpenAI SDKs read OPENAI_BASE_URL (Python and TS); some older tools read OPENAI_API_BASE.
 *  - Headers for OpenAI-style clients cannot come from env, so `mode: "path"` is the default for them when a token is given.
 */
export declare function wrapEnv(opts?: WrapOptions): Record<string, string>;
/** `export X=…` lines for a shell (values single-quoted). */
export declare function shellExports(env: Record<string, string>): string;
/** Parse the `Apostille-*` response headers a gateway adds (case-insensitive; Headers, Map or plain object). */
export declare function readApostilleHeaders(h: {
    get(name: string): string | null;
} | Record<string, string | string[] | undefined>): {
    id: string | null;
    receiptUrl: string | null;
    salt: string | null;
    promise: string | null;
};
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
export declare function receiptRecorder(base?: typeof fetch): {
    fetch: typeof fetch;
    calls: SealedCall[];
    last(): SealedCall | undefined;
};
