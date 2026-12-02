# Apostille threat model (audit, round 0, 2026-12-02)

Source: SPEC §3 (trust points), §5 (program), §6 (gateway), §7 (witnesses, Fidelity Fund), §10 (threat table), CONTRACT §0, §3, §5–§8
notes. Findings live in `FINDINGS.md` as `AP-NN`; every finding has a proof test in `audit/test/` that fails while it is open.
This file lists what we defend, against whom, and the checks every audit round runs as parts land.

## 1. Assets
| asset | where | what losing it means |
|---|---|---|
| A1 Provider API keys of callers | in transit through the gateway (headers, Google `?key=`) | a caller's provider account is spent by someone else |
| A2 Prompt and response plaintext | enclave memory during the call | privacy breach; salted commits leak by dictionary if salts leak |
| A3 Notary signing key | enclave (Grade A) or our server (Grade B) | forged receipts, forged promises, forged heads |
| A4 Truth of a receipt | leaf, promise, batch root on chain, epoch root | the product claim itself; CPI consumers pay or act on it |
| A5 Tab deposits | `Tab` PDAs (lamports, later USDC vaults) | user money |
| A6 Pools | `ops`, `witness_pool`, `fidelity`, `treasury` PDAs | the Fidelity Fund is the headline counter ("nobody could claim it") |
| A7 Witness earnings | `Witness.earned` | pay for honest work |
| A8 Counters and the census | `Config` counters, indexer | public claims on the first screen |
| A9 Admin and upgrade authority | owner keys | everything above |

## 2. Actors
- **Caller** (honest user, agent, AI coin): holds a tab or pays x402; wants a receipt that holds up.
- **Malicious caller**: wants a receipt for something that did not happen, wants free calls, wants another tab to pay.
- **Notary operator (us)**: runs the gateway; in Grade B holds the notary key; is also the admin. Treated as a potential adversary for
  every property the SPEC promises "through the program" (trust point 5).
- **Compromised notary key** (TEE break, Grade B leak, key reused across clusters).
- **Witness**: honest volunteer, lazy free-rider, or a Sybil of the operator.
- **Prover / bounty hunter**: anyone submitting `prove_*`.
- **CPI consumer program** and its adversarial users (they choose the accounts passed to the consumer).
- **Provider endpoint**: honest, or serving another model under a name (out of scope by trust point 2, but must be stated).
- **Network adversary** between the gateway and providers (TLS pinning), and at the public front (logs, CDNs).

## 3. Trust boundaries
1. Client ↔ gateway (tab token, provider key, salt handed back, `Apostille-Id`).
2. Gateway ↔ provider (egress allow-list, TLS, redirects).
3. Gateway ↔ log store ↔ batcher (`leaves.bin` before `post_batch`).
4. Off-chain signatures ↔ on-chain checks (Ed25519 precompile + instructions sysvar).
5. `apostille` ↔ CPI consumers (return data, accounts passed by the consumer's caller).
6. Witnesses ↔ program (cosign sample, vouches).
7. Admin ↔ everything (params inside caps, notice delays, upgrade authority).

## 4. Threats (SPEC §10 expanded; the AP column is where a flaw was found)
| # | threat | property at risk | SPEC mitigation | audit view | AP |
|---|---|---|---|---|---|
| T1 | Notary key leaves the enclave | A3, A4 | Grade A per-boot keys, multi-notary, faults | Grade A is only as strong as notary activation (vouches) | AP-15 |
| T2 | Grade B notary writes "Grade A" into the receipt | A4 | CPI returns grade | the grade bits are notary-written | AP-04 |
| T3 | Notary omits, reorders or substitutes a promised leaf | A4 | index in the promise, `prove_omission` | substituted leaf keeps verifying after the fault | AP-05 |
| T4 | Honest notary faulted falsely | A6, liveness | none stated | cross-deployment promises; long calls vs `max_merge_slots` | AP-01, AP-02 |
| T5 | Notary dodges `prove_late` | A4 | slot window | future-dated `after_slot` | AP-03 |
| T6 | Operator drains the Fidelity Fund through its own notaries | A6 | "only bounties on proven faults" | self-fault is a bounty on a proven fault | AP-14 |
| T7 | Log data withheld; lazy or Sybil witnesses | A4 | sample proof, quorum 3, vouches | sample is predictable; witnesses are free to register | AP-15, AP-16 |
| T8 | Receipt history becomes unverifiable | A4 | ring of 1,024 + epochs | ring can wrap before the fold; epoch leaf loses seq | AP-06, AP-07 |
| T9 | Two different requests (or responses), one commit | A4 | JCS per provider | body-only JCS, number precision, duplicate keys, stream assembly, salt boundary | AP-08, AP-09, AP-10 |
| T10 | Tab drained by metering or settle | A5 | daily cap, `max_settle`, close timeout | any active notary settles any tab; no overbill proof | AP-11, AP-12 |
| T11 | Free calls by recycled holder balances | A5, A8 | 1M holder check | one bag serves many tabs; token account checks | AP-13 |
| T12 | Tab token theft and replay | A5 | session key hash on chain | no audience; path form lands in logs | AP-17 |
| T13 | CPI consumer fooled | A4 | read-only `verify` | fake program id, fake return data, foreign accounts | checks C1–C8 |
| T14 | Provider key exfiltration | A1 | no logs, allow-list, measured code | redirects, query keys, error echo, crash dumps | checks K1–K9 |
| T15 | Fee arithmetic | A5, A6, A7 | splits in params | remainder and witness accounting undefined | AP-20 |
| T16 | Admin and upgrade authority | all | notice delays, freeze plan | stated in trust point 5; Grade B notary path has no vouch quorum | AP-11, AP-14 |
| T17 | Offline verifier says more than it checked | A4 | SDK levels | "included" without an authenticated root | AP-19 |
| T18 | Clock and slot window | A4 | blockhash from ≥ 2 RPCs | notary-chosen; see T5 | AP-03 |
| T19 | Published-text abuse, privacy of hash-only rows | A2 | opt-in, salts | `/r/:id` must never return the salt | check K8 |
| T20 | Spam / DoS | liveness | per-tab limits | test once the gateway runs | — |

## 5. Checks run against each part as it lands
### Program (`program/`)
- P1 Every signed message checked through the Ed25519 precompile: the program reads the instructions sysvar, finds the Ed25519
  instruction, and checks **all** offsets point into that same instruction (`instruction_index == u16::MAX` or its own index), the
  pubkey equals the expected notary/witness, the message equals the bytes the program rebuilt itself, `num_signatures` is what it
  expects. Test: an Ed25519 instruction whose offsets point into another instruction's data.
- P2 `prove_omission`: the proof's index equals the promised index, the proof is for the promised seq's on-chain root (ring or epoch),
  the other leaf differs; size ≤ index also faults. Test: a proof of the promised leaf at a different index must not fault.
- P3 `prove_late`: seq never posted (`seq ≥ next_seq`) or posted after the deadline; an evicted ring entry cannot be read as "never
  posted". `prove_equivocation`: two heads differ in any signed field; a head equal to the on-chain entry does not fault.
- P4 Faults pay once per notary; status checks; bounty `min(fidelity × bps, cap)` with checked math; the pool keeps rent.
- P5 `verify`: hashes the receipt itself (never takes a leaf), RFC 9162 proof length exact for (index, size), index = `leaf_index`,
  seq = `batch_seq`, BatchLog/Epoch/Notary PDAs derived from the receipt's notary, owner = program, faulted-notary rule, grade from
  the Notary account, return data complete.
- P6 Tabs: settle monotonic, per-day window, `max_settle`, cap math, close timer, re-open with the same id, lamport conservation
  (tabs + pools = deposits − withdrawals − claims; shared with fuzz).
- P7 `refresh_exempt`: token account owner is the SPL Token or Token-2022 program, the mint is the root mint, the token account's owner
  is the tab owner, amount ≥ 1M × 10^decimals with decimals read from the mint, one bag one tab per window.
- P8 `fold_epoch`: deterministic ranges, no partial or overlapping epochs, ring not overwritten before fold.
- P9 Governance: every param inside hard caps; notice delays measured from the proposal slot; Grade B notary path; `draw_ops` cap.
- P10 Large accounts created client side: init refuses an account of the wrong size/owner or one already initialised.

### CPI consumers (`program/` example consumer, SDK docs, recipes)
- C1 The consumer invokes a hard-coded `apostille` id (never a program passed as an account without a key check).
- C2 After `invoke`, `get_return_data()` program id equals the `apostille` id.
- C3 The consumer checks the returned leaf/commit equals what it expects (the receipt is for *its* question).
- C4 It reads grade, faulted flag and witness set from the return data, not from the receipt it passed in.
- C5 It binds the receipt to its own context (request_commit of a question it fixed, a model it requires), so a receipt for another
  question cannot be swapped in.
- C6 Replay: the same receipt cannot satisfy two payouts unless the consumer wants that (consumer-side nullifier).
- C7 Accounts passed through to `verify` are checked by `verify` (P5), not trusted by the consumer.
- C8 Compute budget: `verify` with the longest epoch proof fits in the consumer's transaction.

### Gateway and enclave (`gateway/`, `enclave/`)
- K1 Provider key never logged: request logs, error paths, crash dumps, process memory after the call (grep test), stdout of the
  enclave image.
- K2 Upstream fetch with `redirect: 'manual'` or error: a 3xx to a non-allow-listed host never receives `x-api-key`/`Authorization`.
- K3 Egress allow-list enforced at connect time (resolved IP pinned to the TLS session for allow-listed hostnames; no caller-chosen
  upstream; OpenRouter/OpenAI-compatible base never overridable).
- K4 Google `?key=` query parameter stripped from anything logged or committed.
- K5 `tls_spki_hash` taken from the very TLS session that carried the request.
- K6 Tab token: header preferred, path form never logged by any front; expiry short; checked against `Tab.session_key_hash`.
- K7 Passthrough calls carry no `Apostille-Id`; an upstream error never yields a receipt that looks like success.
- K8 The salt is returned only to the caller; `/r/:id` and the log store never hold it.
- K9 Canonicalisation: the bytes committed are the bytes sent upstream; per-provider vectors; duplicate keys refused; streams assembled
  per vectors; the canonical request covers method, path, query (minus credentials) and semantic headers.

### Log, witness, indexer (`log/`, `witness/`, `indexer/`)
- W1 Leaves published before `post_batch`; the batcher is the only poster; a re-post of a seq is refused.
- W2 Witness recomputes the root from the published leaves, checks every promise and the index order, refuses on a gap.
- W3 Sample derivation matches the program's; a witness without the data cannot cosign.
- W4 Attestation check: report_data binding `sha256("APOSTILLE-NOTARY-1" ‖ program_id ‖ notary)`, measurement equals a registered
  build, TCB status, collateral freshness.
- W5 Indexer: no account scans; event replay idempotent; counters equal the program's.
