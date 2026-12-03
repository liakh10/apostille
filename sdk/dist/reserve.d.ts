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
 * A fetch for any SDK that accepts one (Anthropic, OpenAI, Vercel AI SDK, LangChain): when the gateway answers 402 tab_reserve, it
 * runs ensureReserve once and repeats the call once. Nothing was sent to the provider on the refused attempt (the gateway refuses
 * before the upstream call), so the repeat is the first real call. Concurrent refusals share one reserve round.
 */
export declare function reservingFetch(opts: ReserveOptions & {
    onReserve?: (r: Awaited<ReturnType<typeof ensureReserve>>) => void;
}): typeof fetch;
