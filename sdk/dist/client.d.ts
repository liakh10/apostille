/** A small client for the public API v1 (CONTRACT §9) and the gateway's receipt route. fetch only. */
import type { Bundle, Reveal, VerifyResult } from "./verify.js";
export interface ClientOptions {
    /** API base including /v1, e.g. http://127.0.0.1:5892/v1 */
    api?: string;
    fetch?: typeof fetch;
    /** program id used to check signed heads when a bundle does not carry it */
    programId?: string;
    /** the notary's published post-quantum key (64 hex characters); in Node APOSTILLE_PQ_PUB is read when this is absent */
    pqKey?: string;
    /** cluster domain (genesis hash) the receipts must be bound to; MAINNET_DOMAIN on mainnet */
    domain?: string;
    /** gateway origin: fresh receipts (not yet in the API's log copy) are read from its GET /r/:id */
    gateway?: string;
}
export declare class ApiError extends Error {
    status: number;
    body?: unknown | undefined;
    constructor(status: number, message: string, body?: unknown | undefined);
}
export declare class ApostilleClient {
    private opts;
    readonly api: string;
    private f;
    constructor(opts?: ClientOptions);
    get<T = any>(path: string, query?: Record<string, string | number | undefined>): Promise<T>;
    post<T = any>(path: string, payload: unknown): Promise<T>;
    receipt(id: string): Promise<Bundle>;
    /** The gateway's own view of a receipt (available from the first byte of the response), as a bundle. */
    fromGateway(id: string): Promise<Bundle>;
    receipts(query?: {
        limit?: number;
        before?: string;
        provider?: string;
        model?: string;
        tab?: string;
    }): Promise<any>;
    batch(notary: string, seq: string | number): Promise<any>;
    batches(query?: {
        limit?: number;
        notary?: string;
    }): Promise<any>;
    stats(): Promise<any>;
    census(query?: {
        window?: "day" | "week" | "all";
        provider?: string;
    }): Promise<any>;
    tab(address: string): Promise<any>;
    notaries(): Promise<any>;
    witnesses(): Promise<any>;
    feeds(query?: {
        limit?: number;
    }): Promise<any>;
    registerFeed(body: unknown): Promise<any>;
    /** Fetch a bundle and verify it offline. Network is used only to fetch; every check runs locally. */
    verify(id: string, reveal?: Reveal): Promise<VerifyResult & {
        bundle: Bundle;
    }>;
}
