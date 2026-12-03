/**
 * Reservations from the caller's side (CONTRACT §8, audit2 A2-04/A2-16, gateway eb1b640). A notary serves paid calls only inside what it
 * has reserved of the tab's deposit on chain. After opening or topping up a tab, ask the gateway for the notary's signed reservation
 * (`GET /reserve` with the tab token) and submit `reserve` (any payer). Until then a paid call answers 402 `tab_reserve`.
 *   ensureReserve(...)   one round: fetch the offer, check it, send it
 *   reservingFetch(...)  a fetch for any SDK that does that round on a 402 tab_reserve and repeats the call once, waits out the
 *                        gateway's 503 "repeat later" answers, and never repeats a 402 tab_daily_cap
 *   gatewayRefusal(res)  what a refusal means and what to do about it
 */
import { ed25519Verify, toHex } from "./bytes.js";
import { toAddressBytes } from "./base58.js";
import { decodeSig, reserveMessage, type DomainLike } from "./receipt.js";
import { PROGRAM_ID, reserveIxs, type Instruction } from "./chain.js";
import { parseTabToken } from "./token.js";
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

export class GatewayError extends Error {
  constructor(public status: number, public code: string | null, message: string) {
    super(message);
  }
}

/** Ask the gateway for its notary's signed reservation on the token's tab. The token goes in the header, never in the URL. */
export async function fetchReserveOffer(opts: { gateway: string; tabToken: string; fetch?: typeof fetch }): Promise<ReserveOffer> {
  const f = opts.fetch ?? fetch;
  const res = await f(`${opts.gateway.replace(/\/+$/, "")}/reserve`, { headers: { "apostille-tab": opts.tabToken, accept: "application/json" } });
  const body: any = await res.json().catch(() => null);
  if (!res.ok) throw new GatewayError(res.status, res.headers.get("apostille-error"), body?.error?.message ?? `GET /reserve: HTTP ${res.status}`);
  return body as ReserveOffer;
}

/**
 * Turn an offer into the two instructions to send, after checking it: it is for the expected tab, the signature is the notary's over
 * the reserve message rebuilt here from (program id, domain, tab, generation, reserved), and the message the gateway sent is that same
 * message. Nothing the gateway says is taken on trust; a wrong offer throws before anything is sent.
 */
export async function reserveInstructions(offer: ReserveOffer, opts: { programId?: string; domain: DomainLike; expectTab?: string }): Promise<Instruction[]> {
  if (!offer.needed) return [];
  if (!offer.generation || !offer.reserved || !offer.reserve_sig) throw new Error("reserve offer: generation, reserved and reserve_sig are missing");
  if (opts.expectTab && offer.tab !== opts.expectTab) throw new Error(`reserve offer is for tab ${offer.tab}, expected ${opts.expectTab}`);
  const programId = opts.programId ?? PROGRAM_ID;
  const msg = reserveMessage(programId, opts.domain, offer.tab, offer.generation, offer.reserved);
  if (offer.reserve_msg && offer.reserve_msg.toLowerCase() !== toHex(msg)) throw new Error("reserve offer: the gateway's message is not the reserve message for this program, cluster and tab");
  const sig = decodeSig(offer.reserve_sig);
  if (!(await ed25519Verify(toAddressBytes(offer.notary), msg, sig))) throw new Error("reserve offer: the signature is not the notary's over the reserve message");
  return reserveIxs({ notary: offer.notary, tab: offer.tab, generation: offer.generation, reserved: offer.reserved, signature: sig, domain: opts.domain, programId });
}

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
export async function ensureReserve(opts: ReserveOptions): Promise<{ needed: boolean; sent: boolean; signature?: string; offer: ReserveOffer }> {
  const offer = await fetchReserveOffer(opts);
  const expectTab = parseTabToken(opts.tabToken).tab;
  const ixs = await reserveInstructions(offer, { programId: opts.programId, domain: opts.domain, expectTab });
  if (ixs.length === 0) return { needed: false, sent: false, offer };
  const signature = await opts.send(ixs);
  return { needed: true, sent: true, signature: signature || undefined, offer };
}

/** True for the gateway's "this notary holds no unspent reservation" answer (status 402, header `Apostille-Error: tab_reserve`). */
export function isTabReserve(res: { status: number; headers: { get(name: string): string | null } }): boolean {
  return res.status === 402 && res.headers.get("apostille-error") === "tab_reserve";
}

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
const RETRY_DEFAULT_MS: Record<string, number> = { posting_lag: 15_000, notary_inactive: 30_000, notary_status: 5_000, clock_stale: 5_000 };

/** Classify a response: null when it is not a gateway refusal (no `Apostille-Error` header, or a 2xx). */
export function gatewayRefusal(res: { status: number; headers: { get(name: string): string | null } }): GatewayRefusal | null {
  const code = res.headers.get("apostille-error");
  if (!code || (res.status >= 200 && res.status < 300)) return null;
  let action: RefusalAction = "fail";
  let retryAfterMs: number | null = null;
  if (res.status === 402 && code === "tab_reserve") action = "reserve";
  else if (res.status === 402 && code === "tab_daily_cap") action = "wait_day";
  else if (res.status === 402 && code === "tab_empty") action = "top_up";
  else if (res.status === 402 && code === "unsettled") action = "settle";
  else if (res.status === 503 && code in RETRY_DEFAULT_MS) {
    action = "retry";
    const ra = Number(res.headers.get("retry-after"));
    retryAfterMs = Number.isFinite(ra) && ra > 0 ? ra * 1000 : RETRY_DEFAULT_MS[code];
  }
  return { status: res.status, code, action, retryAfterMs };
}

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
export function reservingFetch(opts: ReservingFetchOptions): typeof fetch {
  const base = opts.fetch ?? fetch;
  const maxRetries = opts.maxRetries ?? 2;
  const maxWait = opts.maxRetryWaitMs ?? 60_000;
  const sleep = opts.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
  let round: Promise<Awaited<ReturnType<typeof ensureReserve>>> | null = null;
  const again = (input: any) => (typeof Request !== "undefined" && input instanceof Request ? input.clone() : input);
  const drop = async (res: Response) => {
    try {
      await res.arrayBuffer(); // free the refused response
    } catch {}
  };
  return (async (input: any, init?: any) => {
    let res = await base(again(input), init);
    let reserved = false;
    for (let retries = 0; ; ) {
      const r = gatewayRefusal(res);
      if (!r) return res;
      if (r.action === "reserve" && opts.send && !reserved) {
        reserved = true;
        await drop(res);
        const send = opts.send;
        round ??= ensureReserve({ ...opts, send, fetch: base }).finally(() => {
          round = null;
        });
        const done = await round; // awaited on its own line: `opts.onReserve?.(await round)` would skip the wait when no callback is set
        opts.onReserve?.(done);
      } else if (r.action === "retry" && retries < maxRetries && (r.retryAfterMs ?? 0) <= maxWait) {
        retries++;
        await drop(res);
        opts.onRetry?.(r, retries);
        await sleep(r.retryAfterMs ?? 0);
      } else return res; // tab_daily_cap, tab_empty, unsettled, a second tab_reserve, retries used up: the caller decides
      res = await base(again(input), init);
    }
  }) as typeof fetch;
}
