# Apostille: independent second audit (audit 2)
Date 2026-12-02. Scope: program/programs/apostille/src (+ example consumer), gateway/src, log/lib + log/bin, witness/lib, sdk/src, vs SPEC and CONTRACT, repo c52a9ab (program 67c97ae, quick build of 11:15). Written before reading audit/, SECURITY.md, fuzz/reports.
Tests: audit2/test/gateway.test.mjs (7/7), audit2/test/chain.mjs + chain.sh (26/26, own ports 50899/51900/50000/50100-50300), chain-result.txt. No mainnet, no ~/keys, no model calls.

## Round 2 (re-verification of the fixes, 2026-12-02)
Builds: program c9fa9d5 (canon e50e888; quick build 13:39, newer than every program source), gateway 8f14951, sdk b74ec46, log settler
c1d73d1. The log/ package's cluster-domain sync is still uncommitted in the verifier's working tree: the batcher-dependent proofs (A2-01,
A2-08, R2-02) ran against that tree, the only one that reads domain heads. Tests rewritten as regression tests (each replays its
round-1 attack and asserts the fix): `audit2/test/gateway.test.mjs` 7/7 x2, `audit2/test/chain.mjs` 30/30 x2 (`chain-result.txt`).

| id | round-1 severity | status after the fixes | evidence (round 2) |
|---|---|---|---|
| A2-01 | High | **fixed** (program: no on-chain spacing; batcher: posts at the next step) — the batcher half is in the verifier's uncommitted tree; committed c1d73d1 still waits `last_post_slot + batch_slots` (`dueSlot`), which keeps the lag growth off chain | 133 batches / 20,000 slots, lag 152 flat (round 1: 602 at batch 90) |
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
