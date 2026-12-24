import { toBundle, verifyBundle } from "./verify.js";
export class ApiError extends Error {
    status;
    body;
    constructor(status, message, body) {
        super(message);
        this.status = status;
        this.body = body;
    }
}
export class ApostilleClient {
    opts;
    api;
    f;
    constructor(opts = {}) {
        this.opts = opts;
        this.api = (opts.api ?? "http://127.0.0.1:5892/v1").replace(/\/+$/, "");
        this.f = opts.fetch ?? fetch;
    }
    async get(path, query = {}) {
        const q = new URLSearchParams(Object.entries(query).filter(([, v]) => v !== undefined).map(([k, v]) => [k, String(v)])).toString();
        const res = await this.f(`${this.api}${path.startsWith("/") ? "" : "/"}${path}${q ? `?${q}` : ""}`, { headers: { accept: "application/json" } });
        const text = await res.text();
        let body;
        try {
            body = text ? JSON.parse(text) : null;
        }
        catch {
            throw new ApiError(res.status, `non-JSON answer from ${path}`);
        }
        if (!res.ok)
            throw new ApiError(res.status, body?.error?.message ?? body?.error ?? `HTTP ${res.status}`, body);
        return body;
    }
    async post(path, payload) {
        const res = await this.f(`${this.api}${path}`, { method: "POST", headers: { "content-type": "application/json", accept: "application/json" }, body: JSON.stringify(payload) });
        const body = await res.json().catch(() => null);
        if (!res.ok)
            throw new ApiError(res.status, body?.error?.message ?? body?.error ?? `HTTP ${res.status}`, body);
        return body;
    }
    async receipt(id) {
        try {
            return await this.get(`/receipts/${encodeURIComponent(id)}`);
        }
        catch (e) {
            // not in the API's copy yet (404) or no API reachable: the gateway holds every receipt from its first byte
            if (!this.opts.gateway || (e instanceof ApiError && e.status !== 404))
                throw e;
            return this.fromGateway(id);
        }
    }
    /** The gateway's own view of a receipt (available from the first byte of the response), as a bundle. */
    async fromGateway(id) {
        if (!this.opts.gateway)
            throw new Error("no gateway configured");
        const res = await this.f(`${this.opts.gateway.replace(/\/+$/, "")}/r/${encodeURIComponent(id)}`, { headers: { accept: "application/json" } });
        const body = await res.json().catch(() => null);
        if (!res.ok)
            throw new ApiError(res.status, body?.error?.message ?? body?.error ?? `HTTP ${res.status}`, body);
        return toBundle(body, this.opts.programId, this.opts.domain);
    }
    receipts(query = {}) {
        return this.get(`/receipts`, query);
    }
    batch(notary, seq) {
        return this.get(`/batches/${notary}/${seq}`);
    }
    batches(query = {}) {
        return this.get(`/batches`, query);
    }
    stats() {
        return this.get(`/stats`);
    }
    census(query = {}) {
        return this.get(`/census`, query);
    }
    tab(address) {
        return this.get(`/tabs/${address}`);
    }
    notaries() {
        return this.get(`/notaries`);
    }
    witnesses() {
        return this.get(`/witnesses`);
    }
    feeds(query = {}) {
        return this.get(`/feeds`, query);
    }
    registerFeed(body) {
        return this.post(`/feeds`, body);
    }
    /** Fetch a bundle and verify it offline. Network is used only to fetch; every check runs locally. */
    async verify(id, reveal) {
        const bundle = await this.receipt(id);
        const r = await verifyBundle(bundle, { programId: this.opts.programId, domain: this.opts.domain, reveal, pqKey: this.opts.pqKey });
        return { ...r, bundle };
    }
}
