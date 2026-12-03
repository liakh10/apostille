# Apostille invariants (fuzz)

Three checkers, one list of ids:
- `fuzz/props.mjs`: 55,501 seeded cases per run (round 3 adds the `life` suite, 5,000) against the model in `fuzz/model/` (written from `CONTRACT.md` and the BOARD, not from
  code), each also run differentially through the other implementations: `program/lib/bytes.mjs` (the vectors' writer), `gateway/src`,
  `sdk/dist`, `log/lib`. Replay one case: `SEED=<seed> ONLY=<suite>:<index> node fuzz/props.mjs`.
- `fuzz/vectors-check.mjs`: every byte of `program/test/vectors.json` recomputed by the model.
- `fuzz/chain/drive.mjs`: a seeded random walk on the fuzz validator (RPC 48899, quick build snapshot by `fuzz/chain/build.sh`), every
  accepted instruction mirrored in the model, every account compared with it, hostile calls probed by simulation.
Findings are `FZ-NN` in `reports/fuzz.md`. Known open ones are listed in `props.mjs` (`KNOWN`) and reported, not counted as new.

## Encoders (K)
- **K1** decode(encode(r)) = r and re-encodes to the same bytes (model, program-js, gateway, SDK, log).
- **K2** receipt = 277 bytes + the two model strings (u8 length prefixes), at most 405.
- **K3** every field is committed: any single-field change changes the leaf. **K5** the boundary between the two model strings is too.
- **K4** decoders refuse truncation, trailing bytes, a string over 64 bytes, invalid UTF-8, reserved flag bits, grade 3, version ≠ 1.
- **K6** encoders refuse (never truncate or wrap) a 65-byte string, a u32/u64 overflow, a 31-byte key.
- **K7** domain tags are prefix-free. **K8** no signed message (v2: promise 167 B, head 172 B, settle 186 B, reserve 131 B, tab token
  message) can parse as a Solana transaction message.
- **K9** (v2, A2-09) every signed message binds the program id and the cluster domain (Config.domain = genesis hash): promise binds
  notary, seq, index, leaf, issue slot; head binds notary, seq, size, root, after range; settle binds tab, generation and the four
  counters; reserve binds tab, generation and the cumulative amount. A message signed for another cluster never proves a fault, never
  settles, never passes as a tab token. **K10** signers_hash binds the cosign order.

## Merkle (M), RFC 9162
- **M1** recursive MTH = streamed fold. **M2** every inclusion proof verifies, length ≤ ⌈log2 n⌉.
- **M3** refused in every implementation: a flipped bit, an extra, dropped or swapped element, index = size, index ≥ 2^32, a negative
  index, another leaf, another index.
- **M4** (note) a root does not bind its size: a proof for (i, n) can verify for another n. Sizes come from BatchLog or from a leaf that
  commits them, never from the caller. **M7** (note) an interior node verifies at a shifted (index, size): verify and `prove_omission`
  hash receipt bytes or fix (index, size) from chain.
- **M5** nothing verifies in an empty tree. **M6** consistency proofs verify; mutated ones and wrong sizes are refused.

## Log, epochs, cosigns (E, W)
- **E0** an honest notary's batches post; its complete epochs fold. batch_slots is not enforced on chain (A2-01, round 3: `TooSoon` gone);
  a batch with a zero witness budget is refused sooner than batch_slots / 2 after the previous zero-budget batch (A2-18, `FreeBatchTooSoon`).
- **E1 epoch proofs equal batch proofs**: a receipt verified through its epoch returns the same data as through the ring (leaf, grade,
  notary, seq, index, size, after/before slot, cosign count, witnessed, signers_hash, model hashes, commits, usage, tab, flags); only
  `signers`/`signers_bond`/`via_epoch` may differ (CONTRACT §2). Holds with `APOSTILLE-BATCH-2`; the superseded leaves (`BATCH-1`
  count only, verifier's `EPOCH-1`, a raw root) break it (FZ-04, closed by the program). Checked in the model and on chain after folds.
- **E2** cosign counts are final before a fold reads them. **E3** `post_batch` never evicts a ring root whose epoch is not folded
  (`FoldFirst`, FZ-05). **E4** an incomplete epoch never folds. **E5** a caller's batch record on the epoch path is bound: lying about
  size, slot, seq, cosign count, cosigner set or order fails.
- **W1** an honest cosign is accepted: opens after posted_slot + cosign_delay, closes after cosign_window, sample index from the seed (the
  SlotHashes hash of the oldest slot ≥ posted_slot + cosign_delay, stored by the first cosign), the sample's full receipt and path. A
  non-sample receipt, an unregistered witness, a second cosign, a cosign after the entry is reused are refused.
- **W2** (AP-26) witness pay: the witness share of each settle accrues to the settling notary; a batch takes all of it as its budget;
  each of the first cosign_k cosigners earns budget / cosign_k; the unearned rest returns to the accrual when the cosign entry is reused.

## Verify (V)
- **V1** an honest receipt verifies (ring and epoch); the program takes the ring while it holds the batch (`via_epoch` false).
- **V2 no `verify` success on a faulted notary's later batch**: a faulted notary cannot post; seq ≥ fault_seq never verifies; a batch
  slotted at or after the fault never verifies (defence in depth in the model).
- **V3** batches with seq < fault_seq still verify. **V5** (AP-05, AP-24) seq ≥ fault_seq never does.
- **V4** (AP-15) return data = model field by field; `signers` = the cosigners' indexes in cosign order and `signers_bond` = the sum of
  their bonds, both only while the cosign ring holds the batch (FZ-08: empty afterwards).

## Faults (F)
- **F1 no fault payout without a valid proof**: refused and paying nothing: omission with the true leaf, a forged leaf, a neighbour leaf
  and its proof, an interior node, a promise for another program; bad signature; index ≥ size without a signature; late on a batch
  posted in time, not yet late, a promise edited to another seq or issue slot; equivocation with one head twice, a head matching the
  chain, heads differing only in the after range, a forged second head, a head for another program, a promise signature replayed as a
  head, two heads of different seqs.
- **F2** the same proof is refused the second time (`AlreadyFaulted`); total bounties of a notary ≤ what it forfeited.
- **F4** every valid proof is accepted: omission, omission by size, late (issue_slot + max_merge_slots passed, or an issue slot in the
  future), equivocation of two heads, a head contradicting the chain.
- **F5** bounty = min(fault_cap, fund_before × fault_bps / 10^4, forfeited), forfeited = bond + unwithdrawn ops earnings.
- **F6** (AP-14) the Fidelity Fund never shrinks on a fault and never drops below the third-party money it held.
- **F7** (AP-15) a fault never changes a witness bond. **F8** (AP-14) self-drain by fresh notaries never profits the operator.
- **F9** (AP-24) a proof for an earlier seq stays open on a faulted notary, lowers fault_seq and pays nothing more.

## Money (L, S)
- **L1 lamport conservation**: Σ tab balances + witness pool + Fidelity Fund + treasury + notary bonds + ops earnings + witness bonds =
  deposits − (refunds + witness claims + bounties + treasury withdrawals + ops draws). On chain, account by account: tab = rent +
  deposit − settled; each pool = rent + model; notary = rent + bond + ops_earned; witness = rent + bond; every payout lands exactly.
- **L2** no pool negative. **L3** witness pool = unclaimed earnings + notary accruals + unpaid batch budgets; `Pool.owed` = earnings.
- **L4** a refused operation changes nothing. **L5** bonds sum to the bond holdings. **L6** ops earnings sum; `draw_ops` only from the
  drawing notary's own earnings.
- **S1–S3 settle never above the caps**: charged calls = min(new paid calls, ⌊min(balance, daily room, max_settle) / fee⌋), the rest
  stays for a later settle; per tab per day ≤ daily_cap; settled + balance ≤ deposited.
- **S4** every meter counter is cumulative (`MeterBackwards`); a message that moves nothing is refused (`NothingToSettle`); a settle
  signed for another generation is refused. **S5** the split sums to the fee. **S7** ops/witness/fidelity = ⌊fee × bps / 10^4⌋, the
  treasury takes the rest (≤ 3 lamports of dust). **S8** no settle on a closed tab.

## Tab tokens (T)
- **T1** a valid token is accepted. **T2** refused: expired, another tab, another session key, any flipped bit, a padded or
  non-canonical base64url form, a token for another program id (AP-17).

## Canonicalisation (C), CONTRACT §4
- **C1** equal JSON gives one commit: key order, whitespace, `\u` escapes in any case, `\/`, number spellings.
- **C2** a stream gives one commit for any chunk split (1-byte chunks, mid-code-point, mid-CRLF) and any framing (LF/CRLF/CR, `data:`
  spacing, comments, pings), equal to the buffered body; a truncated stream never commits as complete (except a stream missing only its
  terminal sentinel, whose content is whole: noted).
- **C3** any real difference gives another commit: NFC vs NFD, one more character, one more key.
- **C4** ambiguous inputs are refused: duplicate keys, lone surrogates, integral numbers beyond 2^53 − 1 in any notation (AP-23), invalid
  UTF-8, a BOM, trailing commas, NaN, raw control characters. **C5** a `__proto__` key never vanishes silently. **C6** transport fields
  are not committed.

## Differential (D)
- **D1** program-js, gateway, SDK and log bytes = the model. **D2** their decoders round-trip and are as strict as the program.
- **D3** Merkle roots, paths, consistency proofs = the model, every M3 mutation refused. **D4** tab tokens agree. **D5/D6** the gateway's
  request envelope and stream assembler satisfy C1–C6.

## On chain only (A, P)
- **A** every instruction the driver sends is accepted on chain exactly when the model accepts it (post_batch, cosign, settle, fold,
  close, claim, draw, faults), with the same error class where the model names one.
- **P** probes (simulated, must be refused): corrupted or mismatched Ed25519 heads, a non-sample cosign, a settle for another
  generation, below-bond witness registration, draws above earnings, every F1 proof against an honest notary, the same fault twice.

## Round 2: lives, exemption, CPI, wind-down (`fuzz/model/life.mjs`, `fuzz/chain/drive2.mjs`)
- **G1** a measurement activates only after measurement_delay (permissionless), never twice; a retired one names no new grade A notary.
- **G2** a vouch counts only from a serving witness (not leaving) with bond ≥ vouch_min_bond and age ≥ vouch_age, or a genesis witness;
  once per witness; weight min(bond, vouch_weight_cap). **G3** grade A activates only after notary_delay, with an active measurement,
  ≥ vouch_quorum vouches weighing ≥ vouch_quorum_bond and a genesis vouch while genesis_required; grade B needs only the notice.
- **G4** a notary that was never activated neither posts nor settles (SPEC §5 "signer = an active notary"; OPEN(20) lets a retired one
  settle what it served while active). **G5** retire_notary → withdraw_bond only after unbond_slots, exactly the bond to the ops payer,
  never once faulted; draw_ops only from the notary's own earnings while active or retired.
- **B1** bond accrual: the ops share fills the bond up to bond_target, then ops earnings (exact per settle, account by account).
- **W3** request_leave → no more cosigns or vouches; close_witness by its key only after leave_at = request + witness_unbond: bond +
  earnings + rent exactly to the owner; nobody else closes it while the program runs.
- **X1** exempt calls need the owner's Holder pointing at this tab with until_slot + day_slots ≥ slot; per owner per day ≤ exempt_quota
  (across the owner's tabs and notaries); refresh_exempt needs the owner's token account of the root mint with ≥ holder_min whole
  tokens (a look-alike mint, another owner's account or a smaller bag refused). **X2** (AP-13, disclosed) one bag moved between wallets
  makes several owners exempt within exempt_slots + day_slots, each still under its own daily quota (counted, not a failure).
- **F10** faults on retired notaries pay from what they still hold (none after withdraw_bond); proposed notaries are not faultable; the
  Fidelity Fund never shrinks on any of them (F6 on every state).
- **CPI1** (consumer bounty) the escrow moves only when `verify` succeeds (return data from the Apostille program) and the policy holds:
  model hash, grade ≥ min, cosigns ≥ min, notary not faulted, the bounty's request_commit, the claimer's own tab, the staged response
  opens response_commit with the salt and holds the verdict; then exactly escrow + stage rent to the claimer. **CPI2** (examples)
  treasury pays exactly the proposal's amount once, only for a sealed `APPROVE <id> <recipient> <lamports>` phrase written after the
  proposal to its request; resolver records only an earlier valid sealed answer with exactly one marker, inside the challenge window.
- **Z1** wind-down (`program/wind-down.mjs`, one run from any state): after close_begin no new tab, witness, batch; close_config refused
  while anything is open; after the run the program owns no account, and every recipient got exactly its due: tab owners balance + rent,
  witness owners bond + earnings + rent, ops payers bond + ops earnings, epoch/holder payers their rents, the admin the notary, BatchLog
  and measurement rents (minus the run's fees), the dev the pools above what witnesses earned + pool and config rents (SPEC §14.11).

## Round 3: audit 2 fixes (`fuzz/model/life.mjs` + `state.mjs`, props suite `life`, `drive2.mjs` on program 225f007)
- **R1** (A2-04/A2-16) per tab, Σ unspent reservations (reserved − charged) ≤ deposit − settled; a reservation is taken only from what no
  other notary holds unspent (`NoAllowance`), cumulative (`MeterBackwards`), signed by the notary for this tab generation, by an active
  activated notary of the tab's grade, never on a closing tab. **R2** a settle never moves more than the settling notary's unspent
  reservation; charged ≤ reserved. **R3** at most 4 meter slots per tab; on chain the slots and every counter (paid, exempt, reserved,
  charged) equal the model; `free_meter` (A2-05) only for a faulted notary or a retired one after retire_settle_slots, and it empties the
  slot (its unspent reservation released).
- **X3** (A2-02/03) exempt calls never block: a settle admits min(new exempt, quota − used today) when the owner's Holder points at this
  tab and was refreshed within a day, drops the rest (event `exempt_dropped`), and its paid part is charged as if there were no exempt
  calls; Config.calls_exempt counts admitted calls only. **X4** refresh_exempt is signed and paid by the tab owner (a third party is
  refused); the holder record's rent goes back to that owner.
- **N1** (A2-07) a retired notary settles only within retire_settle_slots of retiring (slot ≤ retired + window), its witness share and
  the accrual unassigned at retirement go to the treasury. **N2** (FZ-12) settle and draw_ops only by a notary that was activated.
- **W4** (FZ-11) a witness owner must be a wallet (system account) at registration; (round 3) a recipient that turns hostile later (a
  program deployed at its address, reassigned, data allocated) must still not block the one-run wind-down (Z1). **W5** (FZ-14) a witness
  registered after a notary's proposal never vouches for it.

- **I1** (CONTRACT §3 stable interface, bb32e86) `verify` return data is VerifyResult v2: 401 bytes, version 2, every field at its CONTRACT
  offset = the model (incl. notary_index/status/fault_seq, witness_budget, signers_n + signers [u32;16]); **I2** `notary_status` returns
  NotaryStatus v1 (79 bytes) = the model (status, fault seq/slot/kind, next_seq, activated/retired slots). vectors.json → `interface`
  offsets = the CONTRACT text. OPEN(25): fault_kind is the first proof's kind.

## Open points the model had to choose (OPEN(n) in `fuzz/model/*`)
6 empty batches (refused) · 13/19 a batch posted after issue_slot + max_merge_slots counts as late (model; untested on chain) ·
15/16 transport fields and assembled shapes (now CONTRACT §4) · 18 `draw_ops` per-day cap not modelled · 20 a retired notary
settles only if it was activated (now CONTRACT, FZ-12) · 21 a leaving witness neither vouches nor cosigns; vouches weigh at vouch time (a vouch
of a witness that later leaves still counts: now disclosed in CONTRACT §2) · 22 the retired settle window is slot ≤ retired +
retire_settle_slots, free_meter after it (slot >) · 23 "registered after the proposal" (FZ-14) counts the proposal's own slot as after
(registered < proposed to vouch) · 24 a reservation needs an active notary (a retired one admits no new calls).
