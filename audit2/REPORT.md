# Apostille: independent second audit (audit 2)
Date 2026-12-02. Scope: program/programs/apostille/src (+ example consumer), gateway/src, log/lib + log/bin, witness/lib, sdk/src, vs SPEC and CONTRACT, repo c52a9ab (program 67c97ae, quick build of 11:15). Written before reading audit/, SECURITY.md, fuzz/reports.
Tests: audit2/test/gateway.test.mjs (7/7), audit2/test/chain.mjs + chain.sh (26/26, own ports 50899/51900/50000/50100-50300), chain-result.txt. No mainnet, no ~/keys, no model calls.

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
