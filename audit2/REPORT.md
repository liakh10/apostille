# Apostille: independent second audit (audit 2)
Date 2026-12-02. Scope: program/programs/apostille/src (+ example consumer), gateway/src, log/lib + log/bin, witness/lib, sdk/src, vs SPEC and CONTRACT, repo c52a9ab (program 67c97ae, quick build of 11:15). Written before reading audit/, SECURITY.md, fuzz/reports.
Tests: audit2/test/gateway.test.mjs (7/7), audit2/test/chain.mjs + chain.sh (26/26, own ports 50899/51900/50000/50100-50300), chain-result.txt. No mainnet, no ~/keys, no model calls.

## Round 2 (re-verification of the fixes, 2026-12-02)
Builds: program c9fa9d5 (canon e50e888; quick build 13:39, newer than every program source), gateway 8f14951, sdk b74ec46, log/witness/
indexer 88dc279 (cluster domain, batcher without spacing, settler on the 186 B message) + 5f8293c, all committed (HEAD dbc2d92). Tests are
regression tests (each replays its round-1 attack and asserts the fix): `audit2/test/gateway.test.mjs` **7/7 x2** and
`audit2/test/chain.mjs` **30/30 x2** (`chain-result.txt`), rerun on that committed HEAD after the verifier's commit; own validator
(ports 50899/51900/50000/50100-50300), stopped after each run.

| id | round-1 severity | status after the fixes | evidence (round 2) |
|---|---|---|---|
| A2-01 | High | **fixed** (program c9fa9d5: no on-chain spacing; batcher 88dc279: no spacing wait, posts at the next step, lag ALERT kept) | 133 batches / 20,000 slots, lag 152 flat (round 1: 602 at batch 90) |
| A2-02 | High | **fixed** (owner-signed `refresh_exempt`; exempt never blocks paid) | stranger refused NotTabOwner; owner re-points, settle charges the 10 paid calls, 2 exempt dropped |
| A2-03 | Medium | **fixed** (exempt clamped to today's quota, rest dropped) | 3 paid charged, 2 exempt counted, 2 dropped |
| A2-04 | Medium | **partially fixed, residual open (Medium)**: the gateway refuses a tab once another notary's meter is on chain, but before the first settle the tab's meters are empty and every notary admits the whole deposit; the settler settles daily or at 2,000 calls | fresh tab: notaries 2 and 3 admit 20 + 20 on a 20-call deposit, 20 paid; after the settle notary 3 refuses (tab_other_notary) |
| A2-05 | Medium | **fixed** (`free_meter`; the gateway refuses a tab with no slot / another notary) — but see A2-16 | slot freed after retire + window; a fifth notary settles |
| A2-06 | Medium | **fixed** (payment and source balance reserved before the first await) | same payment twice -> 200 + 402 x402_replay; two approvals on a one-price source -> 200 + 402. Residual (inherent to `upto`): the payer can still empty the source during the upstream call |
| A2-07 | Medium | **fixed** (`retire_settle_slots` window; witness share and accrual to the treasury) | accrual 75,000 moved at retire; final settle in the window lands with its witness share in the treasury; after the window NotaryState |
| A2-08 | Medium | **fixed** (retry with rollback; persistent failure closes short with a signed head over the durable prefix; no unhandled rejection) | transient: both leaves sealed; persistent: seq 0 closed with 1 leaf containing the delivered (0,0), both seqs posted, process alive |
| A2-09 | Medium | **fixed** (Config.domain = genesis hash in promise/head/settle, TAB-2 token). Note: `init_config` trusts the admin's `domain` (launch.mjs checks it against getGenesisHash) | foreign-domain promise -> WrongMessage, notary keeps its bond; control with this domain still faults |
| A2-10 | Low | **fixed** (auth from headers before the body, 30 s body timeout, request timeout 60 s, per-address cap). Residual: an authenticated caller may still hold 256 x 32 MiB per address | 401 while the body is still being sent; 6 x 30 MiB unauthenticated: +1 MiB server buffers (round 1: ~260-290 MiB) |
| A2-11 | Low | **fixed** (batch_slots no longer gates post_batch) | next non-full batch posts at once under batch_slots 50 > max_merge 8 |
| A2-12 | Low | **fixed, residual Info**: exact first `text` field + `"temperature":0` in the creator-pinned request. Temperature 0 is not determinism at the providers; `has_member` also matches a nested member (creator-controlled request only) | JS model of the Rust checks: negated verdict and temperature 1 refused, exact YES at 0 pays |
| A2-13 | Info | **accepted / disclosed** (CONTRACT §2), unchanged | close_notary still pays the bond while a fault is provable |
| A2-14 | Medium | **fixed** (log/lib/settler.mjs run by the batcher bin) — see A2-17 | the real Settler settles a tab on chain |
| A2-15 | Info | **fixed** (raw query committed, only `key` dropped, repeated parameters refused) | repeated -> QueryError; `beta` committed |

### New in round 2
- **A2-16 Medium (availability, regression of the A2-04/05 fix).** "One notary per tab" at the gateway: once a notary's meter is on a tab,
  every other notary's gateway refuses that tab (`tab_other_notary`, holders' exempt calls included) for as long as that notary is active.
  With two notaries behind one base URL (SPEC §6, two regions at launch) a tab works on one of them only; after a Grade A reboot (a new key
  every boot) every existing tab is refused by the new notary until the old one is retired, `retire_settle_slots` (9,000) pass and someone
  sends `free_meter` for each tab: nothing in the shipped code (gateway, log, sdk, cli) ever sends `free_meter`. Proof: chain A2-05
  section "NEW (availability)"; grep finds no `free_meter` caller. Fix: an on-chain per-notary allowance per tab (also closes the A2-04
  residual), or route a tab to its notary (gateway redirect / 307 to the metering notary's host), and a free_meter crank in the settler for
  retired/faulted notaries' slots.
- **A2-17 Low.** The settler builds `settle` without the owner's Holder as remaining account, so since the A2-02 fix every exempt call it
  settles is silently dropped: `calls_exempt` (a public counter) stays 0 and the owner's on-chain daily quota is never consumed (the
  per-owner bound of AP-13 then lives only in each gateway's memory). Proof: chain R2-02 (the real Settler: 1 paid charged, 2 exempt
  dropped, `used_today` 0). Fix: the settler passes `["holder", tab.owner]` when the meter has exempt calls.
- **A2-18 Low (AP-26 re-check without on-chain spacing).** No extra pool draw: rapid batches split the same accrued witness budget (chain
  R2-01: 6 batches in 5 slots, budgets 757,500/0/0/0/0/0 = the accrual). But a notary can now post a batch every slot and each honest
  witness pays a cosign fee per batch while 5 of 6 carry no budget; `witness/lib/witness.mjs` cosigns every batch regardless of budget.
  Fix: the witness skips (or batches lazily) zero-budget batches beyond the quorum it wants for `witnessed`; or a cap on batches per
  window in the program with slack well above the gateway's rate.
- **Info.** `refresh_exempt` now needs the owner's signature (A2-02 fix) every `exempt_slots` (~1 day): keepers can no longer refresh for
  holders, and `sdk/src/chain.ts refreshExemptIx` still takes a separate `payer` that now always fails unless it is the owner. Make the SDK
  take the owner only.


## Round 4 (origin/main, 2026-12-03)
Builds: program bc4a570 (quick build 19:00, newer than every program source), gateway be13dfd, verifier cfcb29d, sdk fca0f9c, examples
d60c7a1. Tests moved to the new rules (reservations in quarter steps, the daily cap taken at `reserve`, published-only resolver):
`audit2/test/chain.mjs` **44/44 twice** (`chain-result.txt`; own validator on 50899, started with fewer than 3 running, released
between the runs) and `audit2/test/gateway.test.mjs` **9/9 twice**.

| id | round 3 | status after round 4 | evidence |
|---|---|---|---|
| A2-19 | High | **fixed** (the cap is taken at `reserve`; a settle inside a reservation ignores a cap lowered later) | the same attack: 30 paid calls, `set_tab(daily_cap = one call)` + `request_close`: the settler charges all 30 (round 3: 1); a further reservation after the cap is lowered: OverDailyCap |
| A2-20 | Medium | **fixed** | a stranger contests with the claimer's own receipt, the claimer's submit opens it, the bounty pays the claimer |
| A2-21 | Low | **fixed** (order `(after_slot, leaf)`, `cancel` after `deadline_slots`) | the earlier NO of a notary with a higher seq of its own replaces the later YES of another notary; a bounty nobody showed a receipt for is cancelled after the deadline, not before, and not once a receipt is shown. Info: receipts of one slot reading are ordered by leaf hash |
| A2-22 | Medium | **fixed for completed calls; residual open (Medium, example)** | only published receipts count, anyone contests with an earlier one and opens it from the Register text: question 1 freezes as the earliest NO. Residual below |
| A2-11 | Low (reopened) | **fixed** (wait = min(batch_slots, max_merge_slots) / 2) | under batch_slots 60 against max_merge 12 the budget-less batch waits 6 slots and posts; the notary stays active |
| A2-16 residual | Low | **fixed** (step = a quarter of the free deposit; FZ-17 caps a notary at 500 calls unspent) | a 20-call tab is served by two notaries through the SDK flow, 10 + 10, 20 settled; a 40-call tab: 10 and 7 calls reserved |
| A2-23 | Low | **fixed** (a full batch never waits; gateway backpressure) | chain: a full budget-less batch posts at once; scaled model: 149 of 150 full batches posted, max lag 12 slots (round 3: 641) |
| A2-24 | Low | **fixed** (status re-read every 3 s) | 4 s after a fault the notary's gateway answers 503 `notary_inactive` |
| A2-04, A2-17 | fixed | still fixed | the race of two raw 600,000 reservations on 1,000,000: NoAllowance; replay, rollback, other generation, other signer, closing tab refused; the settler counts exempt calls |
| A2-18 | Info residual | unchanged | one settled call (7,500 lamports of witness share) before a batch still lifts the wait: 2 batches in 4 slots |

**A2-22 residual (Medium, resolver example): a caller that cuts its own stream still picks its sample.** `eligible` drops every receipt
with the `upstream_error` flag. The gateway sets that flag on any incomplete answer, and a stream is incomplete when the caller goes
away. A caller streams its published call, reads the first tokens, and drops the connection on an unwanted answer: that receipt
(published, model string present) no longer counts, nobody can contest with it, and the caller's next sample decides.
Proof: `gateway.test.mjs` (a dropped stream is sealed with flags 39: streamed, salted, published, upstream_error, model_reported set)
and chain (question 2: contest with the cut NO is refused NotPublished, `finalize` freezes YES). Fix: let `contest` (and `submit`)
take a published receipt with `upstream_error` when its model hash meets the policy: a provider-side error carries no model string and
fails the policy anyway, a cut answer then blocks the question until it is opened (as "unclear").

Open after round 4: **no High; Medium: the A2-22 residual (example program)**; Info: A2-18 dust budget, A2-21 tie order inside one
slot reading, A2-12 residual, A2-13 (disclosed). Program, gateway, verifier and bounty: every finding of rounds 1-3 is fixed.

## Round 3 (frozen interface, 2026-12-03)
Builds: program bb32e86 (quick build 12-03 17:09, newer than every program source), gateway 0698675, sdk 5de078d/4e5ecc7, verifier 8c62250,
examples (resolver) 5de078d. Tests: `audit2/test/chain.mjs` (reserve flow through the gateway's own Meter and the log's Settler, the
bounty and the resolver programs loaded next to `apostille`) and `audit2/test/gateway.test.mjs`; results at the end of this section.

### Proofs moved to the new flow
| id | status | evidence (round 3) |
|---|---|---|
| A2-04 | **fixed** (per-notary reservations: `reserve`, settle within `reserved - charged`) | two notaries race for a 20-call tab: both sign 12 calls, the second lands NoAllowance, re-offers 8; they admit exactly 12 + 8 and both settle in full (round 2: 20 + 20, 20 paid) |
| A2-16 | **fixed for tabs above one reservation step; residual Low** | several notaries share a tab, and the settler frees retired/faulted notaries' slots (`freeMeters`). Residual: the default step is 200 calls (APOSTILLE_RESERVE_CALLS) capped by what is free, and a reservation is never released while its notary is active: a tab of <= 200 calls (0.01 SOL; the minimum deposit is 20 calls) is taken whole by the first notary, every other notary answers 402 `tab_empty` (chain: 40-call tab). Fix: reserve at most a share of the free deposit (e.g. min(step, free / 2)) and let a notary sign its reservation down to charged + unsettled when the tab goes quiet |
| A2-17 | **fixed** (the settler passes `["holder", owner]`) | the real Settler: reserve sent, 2 exempt calls counted (`calls_exempt` +2, `used_today` 2), 1 paid charged |
| A2-18 | **fixed in the program, two residuals** | a second budget-less batch right after the first: FreeBatchTooSoon. Residual (Info): any budget > 0 lifts the limit, so one settled call (7,500 lamports of witness share) before each batch still lets a notary post every slot, and a cosigner earns 1,071 lamports per 5,000-lamport cosign; the witness cosigns any budget > 0 (make it budget / cosign_k >= its fee). Side effect: A2-23 below |
| A2-11 | **reopened (Low)** | the removed rule came back as `batch_slots / 2` for budget-less batches (most batches: budgets come only from settles). `Params::check` still bounds `batch_slots` (<= 216,000) apart from a notary's snapshotted `max_merge_slots` (600): chain: admin sets batch_slots 60 against max_merge 12, the next budget-less batch is FreeBatchTooSoon, the promise is proven late, the honest notary is faulted. Fix: require `batch_slots / 2 + margin < max_merge_slots` in `check`, or snapshot the spacing into the notary |

Reserve review (no finding beyond the residual above): the cumulative message binds program, domain, tab, generation and amount and is
checked against the notary's key (replay: NothingToSettle; rollback: MeterBackwards; other generation: WrongMessage; another notary's
signature: WrongSigner; closing tab: TabClosing; more than the free deposit: NoAllowance). `Σ unspent <= deposit - settled` holds through
settle, top-up and free_meter; free_meter and a retired notary's final settle are disjoint in time (inside the window free_meter is
refused, after it settle is). GET /meter/:tab hands the signed offer to anyone only for tabs the gateway already served.

### New in round 3
- **A2-19 High: the owner lowers `daily_cap` after the calls and closes the tab; reserved calls are never charged.** `set_tab` lets the
  owner set any `daily_cap >= fee_per_call` at any time; `settle` moves at most `daily_cap - spent_today`; the gateway checks the cap only
  when it admits a call. After N unsettled paid calls (up to the settler's threshold, 2,000 = 0.1 SOL of fees per tab, any number of
  tabs) the owner sends `set_tab(daily_cap = one call)` + `request_close` in one transaction: the settler's settle "at close" moves one
  call, a second moves nothing, and `close_tab` returns the rest `close_delay` later. Chain: 30 sealed paid calls inside a full
  reservation, 1 charged, deposit back less 50,000. Not new code (set_tab is from round 1), it became reachable once fees are actually
  settled. Any tab owner, no token needed; with two notaries the cap is also overcommitted without set_tab (each admits up to the cap
  left). Fix: take the cap at `reserve` time (a notary reserves at most what the day's cap leaves) and let `settle` inside a reservation
  ignore a cap lowered later; or refuse `set_tab` below `spent_today + Σ unspent reservations` and apply a lower cap from the next day.
- **A2-20 Medium (bounty): anyone voids the first sealed yes by contesting with it.** `take` replaces the deciding receipt only when the
  new key is strictly smaller. `contest` needs the receipt and its proof only (public in the log), `submit` needs a staged request and
  response first (two transactions, plaintext on chain before the submit). A stranger, or the creator, contests with the claimer's own
  earliest receipt: it becomes the deciding one, unopened; the claimer's `submit` of the same receipt is NotEarlier; `finish` pays the
  creator. Chain: bounty 0. Fix: an opened submit of the same key replaces an unopened entry (`key <= best` when `best_claimer` is
  default), or contest may only show receipts strictly earlier than an opened one and never opens the window alone.
- **A2-21 Low (bounty).** (a) Receipts of two notaries are ordered by `(after_slot, batch_seq, leaf_index)`, and batch_seq is each
  notary's own counter: within one clock tick (the gateways read the slot every 2 s) a later call through a notary with a lower seq
  ranks earlier, so one extra sample per notary is contest-proof (chain: the earlier NO of notary 1 cannot contest the later YES of
  notary 0, which is paid). Use `(after_slot, leaf)` or refuse ties across notaries. (b) `finish` needs a shown receipt and there is no
  cancel or expiry: a bounty whose policy nobody can meet (model retired, min_witnesses never reached) locks its escrow for good. Add a
  creator reclaim after a deadline.
- **A2-22 Medium (resolver example): "the earliest sealed answer wins" cannot be enforced.** `submit` needs the staged response, which
  only the caller has (salted commit), and the resolver has no plaintext-free contest. The caller asks N times and opens only the answer
  it wants; nobody can show the earlier ones. Chain: the earliest sealed answer is NO, the caller opens its second (YES), a third party's
  attempt fails `Commit`, `finalize` freezes YES. For a market resolver the outcome is bought with calls at 0.00005 SOL each. Fix: count
  only receipts with the `published` flag (plaintext in the Register, so anyone submits the earliest), or add the bounty's contest and
  leave a question whose earliest answer stays unopened unresolved.
- **A2-23 Low (side effect of the A2-18 fix): full budget-less batches are not exempt.** Round 1 exempted full batches from the spacing;
  the new rule does not. Above `max_leaves` per `batch_slots / 2` (4,096 leaves per 75 slots, about 55 calls per slot or 136 calls/s at
  launch values) of traffic that settles nothing between batches
  (x402, exempt, tabs below the settle threshold) the batcher falls behind without bound and promises go late. Proof:
  `gateway.test.mjs` A2-23 (scaled: max_leaves 8, a call per slot): lag 11, 81, 151, ... 641 > 600 after 10 posts; chain: a full batch is
  FreeBatchTooSoon. Fix: exempt `size == max_leaves`, or have the gateway refuse calls (503) when the unposted backlog nears the limit.
- **A2-24 Low (gateway): a faulted or retired notary's gateway keeps sealing.** `ChainTabSource.notaryIndex` reads the Notary account
  until it once sees status active, then never again. After a fault the gateway still admits tab calls (chain: 3 of 3 after the fault),
  signs promises for batches that can never be posted and receipts that never verify, answers `Apostille-Sealed: yes`, and takes x402
  payments for them. Trust point 6 says calls fail closed. Fix: re-read the status every few seconds and refuse (503) unless active.
- **Info.** The settler loops over every open tab each step (one RPC read and one gateway call per tab per second): with thousands of
  tabs this is its own load problem; follow the gateway's "known" tabs instead. GET /meter/:tab signs two messages per unauthenticated
  request.

### Interface review (no finding)
`verify` returns 401 bytes, version 2; `notary_status` 79 bytes, version 1; both as the Apostille program's return data (chain). The
bounty checks the return data's program id and decodes the whole struct; the treasury and resolver check id, length and version, and the
resolver compares `NotaryStatus.notary` with the recorded answer's notary, so another notary's status cannot be passed in.
`notary_status` on a non-Notary account of the program fails (discriminator), a foreign program in place of Apostille is refused before
the CPI. `finish` closes the bounty: no second payout.

### Open after round 3
High: A2-19. Medium: A2-20, A2-22 (examples). Low: A2-11 (reopened), A2-16 residual, A2-21, A2-23, A2-24. Info: A2-18 dust budget,
A2-12 residual, A2-13 (disclosed). Everything else from rounds 1-2 stays fixed.

### Results and the build they ran on
- `audit2/test/chain.mjs`: **41/41, green twice on the frozen build** (program bb32e86 quick build of 17:09; runs of 18:14 and 18:37 local,
  `chain-result.txt` is the second). Own validator on 50899/51900/50000/50100-50300, started only with fewer than 3 validators running,
  stopped after each run (1 min 47 s of chain time each). A run in between scored 40/41 on a timing check of the test itself (the gateway
  reads the tab at `confirmed` and saw a close request one slot late; the program had already refused the reserve with TabClosing): the
  check now waits up to 3 s.
- `audit2/test/gateway.test.mjs`: **8/8 twice** (A2-01, 06, 08, 10, 12, 14, 15 still fixed; A2-23 new).
- **Heads-up, not a finding on a committed state:** at 18:40 the working tree's program changed again (uncommitted FZ-17: a notary's
  unspent reservation is at most half of what the tab holds, `RESERVE_SHARE = 2`) and `program/target/quick` was rebuilt, so the
  interface is not frozen on disk. A third run hit that build and stopped at the first reserve: the gateway 0698675 offers
  min(200 calls, free), here 600,000 of a 1,000,000 tab, and the program now answers NoAllowance. FZ-17 closes the A2-16 residual, but it
  must land together with a gateway whose offer respects the half rule (also when a tab runs low: unspent + step can exceed half of
  what is left), or tabs loop on 402 `tab_reserve`. These proofs need one more run when that pair is committed.

## A2-01 High: batch posting lag grows without bound; honest notary slashed
Where: lib.rs post_batch TooSoon (slot >= last_post_slot + batch_slots); gateway log.mjs closes a batch at firstIssueSlot + 150; batcher posts non-full batches only at due, steps every 2 s.
Problem: the gateway closes a batch every 150 slots from its first issue slot; the program allows the next non-full batch 150 slots after the previous post's landing slot. A post never lands in the slot its step read, so under steady traffic the lag grows by (landing latency + step quantisation - close jitter) on every batch and never shrinks. Past 450 the batch lands after issue_slot + 600: prove_late (e.posted_slot > deadline) pays the bond to anyone.
Proof: real NotaryLog + real Batcher, fake chain applying post_batch rules; a call every 10 slots, post lands 2 slots after its step. Lag 157 -> 202 (batch 10) -> 402 (50) -> 602 (90), about 14,100 slots (~1.6 h); the late leaf carries a valid promise.
Fix: measure spacing on the signed head's window (first_after_slot) or a rate limit with slack; at least program batch_slots well below the gateway window (120 vs 150); batcher steps at due and alerts on lag > 300.

## A2-02 High: moving the Holder bricks the meter; paid calls free, deposit back
Where: settle applies one cumulative meter (paid + exempt); if d_exempt > 0 the Holder must point at this tab and be fresh, else the whole settle fails NotExempt; refresh_exempt is permissionless.
Proof (chain, gateway Meter + ChainTabSource): 12 sealed calls (2 exempt, 10 paid); a stranger re-points the Holder to tab B; meter refused NotExempt with and without the Holder, also the later meter (paid 13); close_tab returns the whole deposit, settled 0. Expiry or selling below holder_min does the same.
Fix: exempt never blocks paid (separate counters or messages; invalid exempt charged as paid or dropped); re-pointing a Holder needs the owner's signature; settle exempt promptly.

## A2-03 Medium: exempt admitted per day, checked on chain as one day
Gateway quota resets daily; settle checks h.used_today + d_exempt (all unsettled, several days) <= quota. Proof (day 60 slots, quota 2): 2 + 2 exempt and 3 paid admitted; ExemptQuota now and a day later, for ever. Fix: as A2-02, plus clamp on chain or per-day exempt counts.

## A2-04 Medium: each notary admits calls up to the whole deposit
meter.mjs counts only its own unsettled calls. Proof: deposit worth 20 calls; notaries 2 and 3 admit 20 each; notary 2 settles 1,000,000; notary 3's settle moves 0 lamports. 40 sealed calls, 20 paid. Fix: per-notary on-chain allowance per tab, or one notary per tab.

## A2-05 Medium: 4 meter slots never freed; the 5th notary never settles
Grade A keys are new every boot, so each reboot is a new Notary. Proof: notaries 0-3 settle; notary 4's gateway admits 5 paid calls; its settle fails MeterFull. Fix: free slots of retired/faulted notaries after a final window; the gateway refuses when there is no slot.

## A2-06 Medium: x402 replay race
x402.mjs sets seen only after awaiting simulation and getAccountInfo. Proof: the same X-PAYMENT sent twice concurrently: two 200 sealed x402 calls, one transfer, source empty; a third send gets x402_replay. Many approvals from one source pass the same way. Fix: reserve the signature before the first await, reserve the balance per call, or transfer before the upstream call and refund the rest.

## A2-07 Medium: retire_notary does not revoke settle
settle accepts RETIRED with no time bound. Proof: 20 slots after retirement a fabricated meter charged 49,950,000 lamports for 999 unserved calls; witness_accrued grows while post_batch is refused NotaryState (stranded witness share). Fix: a retired notary settles only within a window after retired_slot; route its witness share to the pool's free balance or the treasury.

## A2-08 Medium: one failed log write halts the notary for good; the gateway exits
After a failed write the batch is broken and no head is ever signed; append has already opened seq + 1; recover() repairs only the last seq; the rejection from o.closing.finally() is unhandled. Proof (child process): one ENOSPC leaves seq 0 headless, seq 1 signed; a restart does not fix it; the real Batcher posts nothing; promise (0,0) is valid, so it is late from issue + 600; without a handler the process exits 1. Fix: retry, or close the batch with the leaves whose promises were delivered and sign that head; never open seq + 1 while seq has no head; catch the closing promise; alert.

## A2-09 Medium: signed messages carry no cluster binding (residual of AP-01)
Promise, head, settle and tab token bind program_id, which is the same on every cluster. Proof: a promise from the same key with an issue slot 100,000,000 ahead faults the notary at once (bond 1,100,000 forfeited, bounty to an arbitrary recipient); foreign heads and settles replay the same way. Precondition: one key on two clusters (the Grade B key is a file; the gateway defaults to notary-lab.json; IA staging is planned). Fix: bind messages to the genesis hash or a random domain stored in Config at init_config, bump the tags, never reuse keys across clusters.

## A2-14 Medium: nothing submits settle
Only GET /meter/:tab exists; no shipped component builds a settle instruction (59 files scanned; the drill's settle found as positive control). Combined with close_tab after close_delay (A2-02 shows it), fees are collected only by hand. Fix: a settler next to the batcher (daily, and immediately when close_at != 0); refuse tabs whose unsettled calls exceed a threshold.

## A2-10 Low: unauthenticated 32 MiB buffering, no request timeout
readBody and parseStrict run before the tab/x402 check; requestTimeout = 0. Proof: an incomplete 32 MiB request is unanswered after 6 s; 6 unauthenticated 30 MiB bodies add ~260-290 MiB of buffers before 401. Fix: authenticate from headers first, add a body timeout and per-IP limits.

## A2-11 Low: batch_slots can exceed a notary's max_merge_slots
Proof: admin sets batch_slots 50 against max_merge 8; the next batch is TooSoon; the promise is proven late and the honest notary is faulted. Fix: snapshot batch_slots at propose, or cross-check against live notaries.

## A2-12 Low: example consumer pays a resampled or negated verdict (residual of AP-31/AP-34)
A fixed Apostille-Salt gives one request_commit across calls, so a claimer resamples until YES; "I will not say VERDICT: YES; VERDICT: NO" also matches. Fix: pay the first sealed answer, require temperature 0, match a parsed field instead of a substring.

## A2-13 Info: wind-down beats a provable fault (related to AP-14)
A provable late promise simulates fine; close_begin + close_notary pay bond + ops (577,500) to the ops payer; the proof then fails with AccountNotInitialized. Fix: close_notary only after retired_slot + unbond_slots; disclose that the Fund can be swept.

## A2-15 Info: query collapse in request_commit (residual of AP-08)
The commit uses Object.fromEntries(url.searchParams) (last value wins, beta dropped) while the upstream gets url.search verbatim. Fix: commit the raw query minus the credential, or refuse repeated parameters.

## Checked, no finding
Ed25519 layout parsing; tags and lengths 135/140/154 B; root_from_proof; parse_receipt; PDA/owner/has_one checks; verify (config seeds, Notary/Epoch owner + discriminator, epoch hop, program id checked by the example consumer); BatchLog binding; bounty and split arithmetic; witness budget recycling; overflow-checks on in release; strict JSON and JCS; SSE index bounds; provider key handling.

## Comparison with audit/findings.json
New: A2-01 (regression of the AP-26 fix), 02, 03, 05, 06, 08, 10, 11, 14.
Related, not duplicates: A2-04 (AP-12, gateway half), A2-07 (AP-11, retired notary), A2-13 (AP-14).
Residuals of audit 1 fixes: A2-09 (AP-01), A2-12 (AP-31/AP-34), A2-15 (AP-08).
No exact duplicates.

Round 2 comparison: A2-16, A2-17, A2-18 are new (not in audit/findings.json); A2-18 re-opens the AP-26 question after the TooSoon removal
and finds the money side intact.
