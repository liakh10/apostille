import { type DomainLike } from "./receipt.js";
import { type Instruction } from "./chain.js";
import type { SendInstructions } from "./tx.js";
/** What `GET /reserve` answers. `needed: false` means the notary already holds enough (or the tab has nothing free). */
export interface ReserveOffer {
    tab: string;
    notary: string;
    needed: boolean;
    held: string;
    free: string;
    generation?: string;
    reserved?: string;
    added?: string;
    reserve_msg?: string;
    reserve_sig?: string;
}
export declare class GatewayError extends Error {
    status: number;
    code: string | null;
    constructor(status: number, code: string | null, message: string);
}
/** Ask the gateway for its notary's signed reservation on the token's tab. The token goes in the header, never in the URL. */
export declare function fetchReserveOffer(opts: {
    gateway: string;
    tabToken: string;
    fetch?: typeof fetch;
}): Promise<ReserveOffer>;
/**
 * Turn an offer into the two instructions to send, after checking it: it is for the expected tab, the signature is the notary's over
 * the reserve message rebuilt here from (program id, domain, tab, generation, reserved), and the message the gateway sent is that same
 * message. Nothing the gateway says is taken on trust; a wrong offer throws before anything is sent.
 */
export declare function reserveInstructions(offer: ReserveOffer, opts: {
    programId?: string;
    domain: DomainLike;
    expectTab?: string;
}): Promise<Instruction[]>;
export interface ReserveOptions {
    gateway: string;
    tabToken: string;
    domain: DomainLike;
    programId?: string;
    /** signs and sends the instructions (a wallet adapter, web3.js, or `payerSender` from this SDK); any payer may submit a reserve */
    send: SendInstructions;
    fetch?: typeof fetch;
}
/** One round: fetch the offer, verify it, send `reserve`. Returns what happened; `sent` is false when no reservation was needed. */
export declare function ensureReserve(opts: ReserveOptions): Promise<{
    needed: boolean;
    sent: boolean;
    signature?: string;
    offer: ReserveOffer;
}>;
/** True for the gateway's "this notary holds no unspent reservation" answer (status 402, header `Apostille-Error: tab_reserve`). */
export declare function isTabReserve(res: {
    status: number;
    headers: {
        get(name: string): string | null;
    };
}): boolean;
/**
 * What to do with a refusal from the gateway (it refuses before anything goes to the provider, and says why in `Apostille-Error`):
 *   reserve   402 tab_reserve: GET /reserve, submit `reserve`, repeat the call
 *   retry     503 posting_lag (batches behind on chain; `Retry-After` says how long), 503 notary_inactive / notary_status (the notary
 *             is not active on chain, or its status cannot be read right now), 503 clock_stale: repeat later
 *   wait_day  402 tab_daily_cap: the tab's daily cap is used up; do not repeat before the next day (216,000 slots) or raise the cap
 *   top_up    402 tab_empty: the deposit is used up or held by other notaries
 *   settle    402 unsettled: too many unsettled calls on the tab; they must settle on chain first (the settler does it)
 *   fail      anything else the gateway refused (tab_closing, tab_meter_full, a bad token, …)
 */
export type RefusalAction = "reserve" | "retry" | "wait_day" | "top_up" | "settle" | "fail";
export interface GatewayRefusal {
    status: number;
    code: string;
    action: RefusalAction;
    /** for `retry`: how long the gateway asked to wait (Retry-After), else a default per code */
    retryAfterMs: number | null;
}
/** Classify a response: null when it is not a gateway refusal (no `Apostille-Error` header, or a 2xx). */
export declare function gatewayRefusal(res: {
    status: number;
    headers: {
        get(name: string): string | null;
    };
}): GatewayRefusal | null;
export interface ReservingFetchOptions extends Omit<ReserveOptions, "send"> {
    /** without `send`, a 402 tab_reserve comes back as it is (the 503 waits still apply) */
    send?: SendInstructions;
    onReserve?: (r: Awaited<ReturnType<typeof ensureReserve>>) => void;
    /** how many times a 503 "repeat later" is repeated (default 2) and the longest single wait accepted (default 60 s) */
    maxRetries?: number;
    maxRetryWaitMs?: number;
    onRetry?: (r: GatewayRefusal, attempt: number) => void;
    /** for tests */
    sleep?: (ms: number) => Promise<void>;
}
/**
 * A fetch for any SDK that accepts one (Anthropic, OpenAI, Vercel AI SDK, LangChain) that handles the gateway's refusals:
 *  - 402 tab_reserve: one reserve round (ensureReserve), then the call once more; concurrent refusals share one round;
 *  - 503 posting_lag / notary_inactive / notary_status / clock_stale: waits what `Retry-After` says (or a default) and repeats, at
 *    most `maxRetries` times; a wait longer than `maxRetryWaitMs` is not taken and the 503 comes back;
 *  - 402 tab_daily_cap (and every other refusal): comes back untouched. A daily cap does not clear before the next day, so nothing
 *    here repeats it; check `gatewayRefusal(response)`.
 * Nothing was sent to the provider on a refused attempt (the gateway refuses before the upstream call), so a repeat is the first
 * real call.
 */
export declare function reservingFetch(opts: ReservingFetchOptions): typeof fetch;
