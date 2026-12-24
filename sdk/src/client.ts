/** A small client for the public API v1 (CONTRACT §9) and the gateway's receipt route. fetch only. */
import type { Bundle, Reveal, VerifyResult } from "./verify.js";
import { toBundle, verifyBundle } from "./verify.js";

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

export class ApiError extends Error {
  constructor(public status: number, message: string, public body?: unknown) {
    super(message);
  }
}

export class ApostilleClient {
  readonly api: string;
  private f: typeof fetch;
  constructor(private opts: ClientOptions = {}) {
    this.api = (opts.api ?? "http://127.0.0.1:5892/v1").replace(/\/+$/, "");
    this.f = opts.fetch ?? fetch;
  }

  async get<T = any>(path: string, query: Record<string, string | number | undefined> = {}): Promise<T> {
    const q = new URLSearchParams(Object.entries(query).filter(([, v]) => v !== undefined).map(([k, v]) => [k, String(v)])).toString();
    const res = await this.f(`${this.api}${path.startsWith("/") ? "" : "/"}${path}${q ? `?${q}` : ""}`, { headers: { accept: "application/json" } });
    const text = await res.text();
    let body: any;
    try {
      body = text ? JSON.parse(text) : null;
    } catch {
      throw new ApiError(res.status, `non-JSON answer from ${path}`);
    }
    if (!res.ok) throw new ApiError(res.status, body?.error?.message ?? body?.error ?? `HTTP ${res.status}`, body);
    return body as T;
  }

  async post<T = any>(path: string, payload: unknown): Promise<T> {
    const res = await this.f(`${this.api}${path}`, { method: "POST", headers: { "content-type": "application/json", accept: "application/json" }, body: JSON.stringify(payload) });
    const body: any = await res.json().catch(() => null);
    if (!res.ok) throw new ApiError(res.status, body?.error?.message ?? body?.error ?? `HTTP ${res.status}`, body);
    return body as T;
  }

  async receipt(id: string): Promise<Bundle> {
    try {
      return await this.get(`/receipts/${encodeURIComponent(id)}`);
    } catch (e) {
      // not in the API's copy yet (404) or no API reachable: the gateway holds every receipt from its first byte
      if (!this.opts.gateway || (e instanceof ApiError && e.status !== 404)) throw e;
      return this.fromGateway(id);
    }
  }

  /** The gateway's own view of a receipt (available from the first byte of the response), as a bundle. */
  async fromGateway(id: string): Promise<Bundle> {
    if (!this.opts.gateway) throw new Error("no gateway configured");
    const res = await this.f(`${this.opts.gateway.replace(/\/+$/, "")}/r/${encodeURIComponent(id)}`, { headers: { accept: "application/json" } });
    const body: any = await res.json().catch(() => null);
    if (!res.ok) throw new ApiError(res.status, body?.error?.message ?? body?.error ?? `HTTP ${res.status}`, body);
    return toBundle(body, this.opts.programId, this.opts.domain);
  }
  receipts(query: { limit?: number; before?: string; provider?: string; model?: string; tab?: string } = {}) {
    return this.get(`/receipts`, query);
  }
  batch(notary: string, seq: string | number) {
    return this.get(`/batches/${notary}/${seq}`);
  }
  batches(query: { limit?: number; notary?: string } = {}) {
    return this.get(`/batches`, query);
  }
  stats() {
    return this.get(`/stats`);
  }
  census(query: { window?: "day" | "week" | "all"; provider?: string } = {}) {
    return this.get(`/census`, query);
  }
  tab(address: string) {
    return this.get(`/tabs/${address}`);
  }
  notaries() {
    return this.get(`/notaries`);
  }
  witnesses() {
    return this.get(`/witnesses`);
  }
  feeds(query: { limit?: number } = {}) {
    return this.get(`/feeds`, query);
  }
  registerFeed(body: unknown) {
    return this.post(`/feeds`, body);
  }

  /** Fetch a bundle and verify it offline. Network is used only to fetch; every check runs locally. */
  async verify(id: string, reveal?: Reveal): Promise<VerifyResult & { bundle: Bundle }> {
    const bundle = await this.receipt(id);
    const r = await verifyBundle(bundle, { programId: this.opts.programId, domain: this.opts.domain, reveal, pqKey: this.opts.pqKey });
    return { ...r, bundle };
  }
}
