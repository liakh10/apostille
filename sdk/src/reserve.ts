/**
 * Reservations from the caller's side (CONTRACT §8, audit2 A2-04/A2-16, gateway eb1b640). A notary serves paid calls only inside what it
 * has reserved of the tab's deposit on chain. After opening or topping up a tab, ask the gateway for the notary's signed reservation
 * (`GET /reserve` with the tab token) and submit `reserve` (any payer). Until then a paid call answers 402 `tab_reserve`.
 *   ensureReserve(...)   one round: fetch the offer, check it, send it
 *   reservingFetch(...)  a fetch for any SDK that does that round on a 402 tab_reserve and repeats the call once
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
 * A fetch for any SDK that accepts one (Anthropic, OpenAI, Vercel AI SDK, LangChain): when the gateway answers 402 tab_reserve, it
 * runs ensureReserve once and repeats the call once. Nothing was sent to the provider on the refused attempt (the gateway refuses
 * before the upstream call), so the repeat is the first real call. Concurrent refusals share one reserve round.
 */
export function reservingFetch(opts: ReserveOptions & { onReserve?: (r: Awaited<ReturnType<typeof ensureReserve>>) => void }): typeof fetch {
  const base = opts.fetch ?? fetch;
  let round: Promise<Awaited<ReturnType<typeof ensureReserve>>> | null = null;
  return (async (input: any, init?: any) => {
    const replay = typeof Request !== "undefined" && input instanceof Request ? input.clone() : input;
    const res = await base(input, init);
    if (!isTabReserve(res)) return res;
    try {
      await res.arrayBuffer(); // free the refused response
    } catch {}
    round ??= ensureReserve({ ...opts, fetch: base }).finally(() => {
      round = null;
    });
    const r = await round;
    opts.onReserve?.(r);
    return base(replay, init);
  }) as typeof fetch;
}
