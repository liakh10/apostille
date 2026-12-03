---
title: Fees and tabs
order: 4
description: What a sealed call costs, how tabs, reservations and settles work, and where the fees go.
---
# Fees and tabs

You pay your provider as you always do, with your own key. Apostille adds a small fee per sealed call, settled from a **tab**: a deposit the program holds for you. The gateway never sees your wallet: you open the tab once, then a throwaway session key signs short-lived tab tokens.

| | Launch setting |
|---|---|
| Fee per sealed call | 0.00005 SOL. A tab keeps the fee it opened with: a later cut reaches it, a rise does not |
| Tab deposit | 0.001 to 100 SOL, with a daily cap you choose when you open it and can change later |
| Free for holders | 2,000 calls per owner per day on the one tab the owner points at, with 1,000,000 $APOSTILLE in the owner's token account |
| Split of each fee | 55% operations, 15% witnesses, 20% Fidelity Fund, 10% treasury |
| Daily cap | taken when a notary reserves: no notary can reserve more of a tab in a day than its cap |
| One notary | holds at most 500 calls' worth of a tab unspent |
| One settle | moves at most 1 SOL, and never more than that notary's unspent reservation |
| Leaving | any time: you ask, and after a notice window of 9,000 slots everything left returns to you; a final settle may land inside the window |

Every parameter has a hard cap in the program. Every leaf in the log names its tab, so a tab owner can recount every fee.

## Reservations

A notary serves paid calls only inside the part of your deposit it has **reserved** on chain, and a settle never moves more than that notary's unspent reservation. Several notaries can serve one tab (up to four), each inside its own part, so two notaries can never spend the same lamports. The program bounds every reservation three ways: it fits in the deposit no other notary holds unspent, it keeps one notary's unspent part at 500 calls' worth or less, and it counts against the tab's **daily cap**. The cap is spent when a notary reserves, not when it settles: lowering the cap later limits only future reservations, never what is already reserved.

Right after you open or top up a tab no reservation exists yet, and the first paid call answers `402` with the header `Apostille-Error: tab_reserve`. Nothing is sent to your provider. One transaction fixes it, and any payer may send it:

1. `GET /reserve` on the gateway with your tab token returns the notary's signed reservation: the 131-byte reserve message on [The receipt, byte by byte](receipt.md).
2. Send the program's `reserve` instruction with the Ed25519 check of that signature right before it. `npx github:liakh10/apostille tab reserve` and the SDK's `reservingFetch` do both steps.

The gateway reserves in small steps: a quarter of the tab's free calls, at most 200 calls, and never more than the program accepts. The next step is offered when less than half a step of room is left; the settler posts it together with its settles, so after the first one you do nothing. Holder-exempt calls need no reservation.

## When the gateway refuses

A refusal comes before anything goes to your provider, with the reason in the `Apostille-Error` header, so repeating is always safe:

| Status | `Apostille-Error` | Meaning | What to do |
|---|---|---|---|
| 402 | `tab_reserve` | this notary holds no unspent reservation on the tab | `GET /reserve`, send `reserve`, repeat |
| 402 | `tab_daily_cap` | today's cap is already reserved | do not repeat today: it clears on the next day (216,000 slots), or the owner raises the cap |
| 402 | `tab_empty` | the deposit is used up or held by other notaries | top up, then reserve |
| 402 | `unsettled` | too many unsettled calls on the tab | wait for the settle on chain, then repeat |
| 503 | `posting_lag` | the notary's batches are behind on chain; no new promise is made until they land | repeat after `Retry-After` seconds |
| 503 | `notary_inactive`, `notary_status` | the notary is not active on chain, or its status cannot be read right now (the gateway re-reads it every few seconds) | repeat later, or use another notary's gateway |
| 503 | `clock_stale` | no fresh slot reading | repeat in a few seconds |

The SDK's `reservingFetch` does the reserve round and the waits for you, and `gatewayRefusal` names the action for the rest. When the notary's batches fall behind, calls that settle nothing on chain (x402, holder-exempt) are held back first and every sealed call a little later, so a notary never piles up promises it cannot post in time.

## Settles

The notary signs a cumulative meter for your tab: paid calls, exempt calls, tokens and a running hash over the tab's leaves. Anyone may submit it. Paid calls are charged the tab's fee each, as many as fit in the deposit, that notary's unspent reservation and the settle cap; the rest waits for a later settle. A replayed meter moves nothing, and a reopened tab starts a new generation, so an old meter cannot be used on it.

Where a settled fee goes:

- **Operations, 55%.** To the settling notary's account: first its bond, up to 2 SOL, then operating income. On a proven fault the bond and the income not yet drawn move into the Fidelity Fund.
- **Witnesses, 15%.** It becomes the witness budget of that notary's next batch; each of the first seven cosigners of the batch earns a seventh. A batch posted with nothing settled since the previous one pays witnesses nothing.
- **Fidelity Fund, 20%**, and **treasury, 10%**.

A retired notary can settle only for 9,000 slots after it retires, and the witness part of those settles goes to the treasury. Once that window has passed, or once a notary is faulted, anyone can free its slot on a tab, which releases its unspent reservation back to the deposit.

## Holders and x402

The holder exemption is checked against the token account the owner passes, never by scanning accounts, in a transaction the tab owner signs. It lasts about a day (216,000 slots) and then needs a refresh. The balance is read at the refresh only, so one bag moved between wallets can refresh more than one owner within a day; each owner is still bound by the daily quota.

Agents that speak x402 can pay per call with an `upto` payment instead of a tab: one payment buys one call, and a refused or unsealed call moves nothing.
