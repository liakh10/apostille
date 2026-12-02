# Apostille fuzz report

Part `fuzz` of the build (BUILD.md). Invariants: `fuzz/INVARIANTS.md`. Model: `fuzz/model/` (codec, RFC 9162 Merkle, state machine,
canonicalisation), written from `CONTRACT.md` and the BOARD, never from another part's code. Every run below is reproducible from its
seed; any single case replays alone.

## How to run
```
node fuzz/vectors-check.mjs                      # program/test/vectors.json recomputed by the model
SEED=1 node fuzz/props.mjs                       # 50,501 cases, ~4.5 min → fuzz/results/props-1.json
SEED=1 ONLY=faults:123 node fuzz/props.mjs       # replay one case
zsh fuzz/chain/build.sh                          # quick-build snapshot of program/ (SNAP_REF=<commit> for a commit) → results/snapshot.json
zsh fuzz/chain/run.sh 250 1 2                    # fresh validator per seed (ports 48899/49900/48000), driver, validator stopped
SNAP_REF=67c97ae zsh fuzz/chain/build.sh         # round 2: also copies program/wind-down.mjs + ops.mjs + idl at that ref
zsh fuzz/chain/run2.sh 260 1 2                   # round 2: walks, 5 mid-state wind-downs, econ, revouch, hostile, round 1 again
MODE=walk|mid|econ|revouch|hostile SEED=n node fuzz/chain/drive2.mjs   # one mode on a running fuzz validator
```
Targets the property suites cross-check (each loads if present, else a note in the result): `program/lib/bytes.mjs`, `gateway/src`,
`sdk/dist`, `log/lib`.

## Results (2026-12-02)
| check | run 1 | run 2 |
|---|---|---|
| `vectors-check.mjs` vs program/test/vectors.json (f80f968) | 255 comparisons, 0 mismatches | same file, 0 mismatches |
| `props.mjs` (50,501 cases: codec 10k, merkle 8k, consistency 2.5k, epoch 1.2k, faults 6k incl. self-drain, money walk 5k, tokens 0.8k, canonicalisation 10k, streams 7k) | seed 1: 2,613,742 checks, 0 new failures | seed 2: 2,611,708 checks, 0 new failures |
| known open, reported not counted | FZ-01 SDK + log (356/10k), FZ-02 gateway + program-js (977/23.6k) | FZ-01 (392/10k), FZ-02 (1,024/23.6k) |
| `chain/drive.mjs` on the quick build of program f80f968 (snapshot ef2d7933…) | seed 1: 250 steps, 2,436 checks, 0 unexpected; 47 batches, 12 cosigns, 20 settles, 6 folds, 48 verifies (16 by epoch), equivocation + late faults, 170 probes refused | seed 2: 250 steps, 2,342 checks, 0 unexpected; 50 batches, 8 cosigns, 27 settles, 3 folds, 34 verifies (7 by epoch), equivocation + late faults, 166 probes refused |

Invariants the lead asked for, all green in the model (50k cases ×2) and on chain (2 seeds): lamport conservation (L1, account by account
on chain), no fault payout without a valid proof (F1: 15 hostile proof kinds in the model, 6 on chain), no `verify` success on a faulted
notary's later batch (V2/V5), settle never above the caps (S1–S3, S6, clamping checked on chain), epoch proofs equal batch proofs (E1, on
chain after every fold), AP-14 fund never shrinks + self-drain by fresh notaries never profits (F6, F8), AP-15 verify returns the signer
set and bond = model (V4) and no witness slash (F7), gateway canonicalisation (C1–C6: key order, unicode escapes, 1-byte and
mid-code-point stream splits, CR/LF/CRLF framing, NFC ≠ NFD, ambiguous JSON refused).

## Round 2 (2026-12-02): lives, exemption, CPI, wind-down
Program build: quick snapshot of **67c97ae** (`results/snapshot.json`, .so sha256 b727e6d8…). That is also the program's committed
Rust at HEAD: e50e888 (committed during this round) carries only the v2 IDL/vectors/bytes.mjs (A2-09); the Rust for them, A2-02/05/07,
is still uncommitted in program/'s working tree, so a build of HEAD sources = 67c97ae while HEAD's IDL describes another program. The
wind-down is the product script `program/wind-down.mjs` at 67c97ae (copied with its IDL by build.sh; see FZ-15 for why).
Model: `fuzz/model/life.mjs` (from CONTRACT §1/§2/§8, SPEC §5/§14.11, LAUNCH "Closing"); driver `fuzz/chain/drive2.mjs`; ids G/W3/B1/X/F10/
CPI/Z in INVARIANTS.md. Every account above rent is compared with the model every 10 steps; every payout lands exactly (recipients are
non-signing accounts; the admin's share is checked net of the run's fees).

| run | steps | checks | unexpected | covered |
|---|---|---|---|---|
| walk seed 1 → wind-down | 260 | 2,410 | 0 | 344 accepted / 165 refused / 14 probes; 10 notaries (5 grade A, 1 activated by vouches), 4 faulted (2 active, 2 retired), 3 witnesses left with their bonds, 7 epochs, 3 exempt settles, 2 re-pointed exemptions, 26 resolver answers, 2 treasury spends; wind-down rc 0, 0 accounts, 480,388,720 lamports to 19 recipients exact |
| walk seed 2 → wind-down | 260 | 2,622 | 0 | 314 / 138 / 27; 11 notaries (5 grade A), faults on retired and on an already faulted notary (AP-24), consumer bounty paid, 2 treasury spends; wind-down rc 0, 0 accounts, 608,446,960 lamports to 21 recipients exact |
| mid seed 3: 5 random mid-states (30–62 steps) → wind-down each | 231 | 2,384 | 0 | proposed/active/retired/faulted notaries, leaving witnesses, closing tabs, a holder record; each run rc 0, 0 accounts left, 270M–502M lamports to 14–17 recipients exact |
| econ (directed) | 30 + scenario | 501 | 0 | bond fills to bond_target exactly then ops earnings; draw_ops exact, above-earnings and stranger draws refused; retire → withdraw_bond TooEarly → after unbond_slots exact; AP-13: one bag moved, two owners exempt the same day, each under its quota (7th call ExemptQuota), exemption gone after until_slot + day_slots; wind-down clean |
| revouch (directed) | 20 + scenario | 263 | 0 | FZ-14; wind-down clean |
| hostile (directed) | 15 + 5 witnesses | 171 | 0 | FZ-11: owner = its own witness PDA / Clock sysvar / program id → close_witness refused, run rc 1, 22 accounts left, close_config StillLive; owner = witness pool closes (its bond lands in the pool, then the dev); control wallet closes |
| round 1 `drive.mjs` again on 67c97ae (prove_* `old` arg, 96 B ring entries) | 2 × 250 | 2,435 + 2,342 | 0 | as round 1: 47/50 batches, 12/8 cosigns, 20/27 settles, 6/3 folds, 48/34 verifies (16/7 by epoch), equivocation + late faults, 142/135 probes refused |

Held on chain in every run: L1 per account (tabs, pools, notaries = rent + bond + ops, witnesses = rent + bond, holders = rent), no payout
without proof (bounties only on valid equivocation proofs on active/retired notaries, consumer/treasury/resolver pay only on a verified
sealed answer meeting their rules, bonds only after their unbond window), the Fidelity Fund never shrank on a fault (F6 on active,
retired and faulted notaries), caps (settle S1–S3, exempt quota per owner per day, cosign_k, vouch quorum/weight), the doors shut after
close_begin (open_tab, register_witness, post_batch, early close_config refused) and every wind-down from a normal state left zero
program accounts with every lamport back. Props `SEED=1` re-run after the model change (signers_bond from the ring entry, FZ-08 as
committed): 50,501 cases, 2,613,742 checks, 0 failures (FZ-01/FZ-02 no longer reproduce).
Not covered in round 2: witness pay on cosigns (few cosigns land; round 1 covers W1/W2), epoch-path faults (FZ-10 path), Token-2022
holder accounts, vouches of witnesses that leave before activation (they keep counting; the model notes it, CONTRACT is silent).

## Findings
| id | severity | part | what | status |
|---|---|---|---|---|
| FZ-01 | Medium | gateway, devx, verifier | a model string starting with U+FEFF lost it on decode (`TextDecoder` default `ignoreBOM: false`): decode → encode gave other bytes and another leaf | gateway fixed (5c90ed2); SDK and log/lib still drop it (392/10,000 random receipts) |
| FZ-02 | Low | gateway, program-js | `verifyProof` / `rootFromProof` accept a negative index (≡ i mod n for power-of-two sizes; −1 in a 1-leaf tree). Rust `root_from_proof` takes u64: the chain is safe | open (JS only) |
| FZ-03 | High (interop) | program, gateway, verifier, devx | promise bytes disagreed (gateway 135 B AP-01, the rest 63 B) | closed: CONTRACT §3 fixed 135 B, all parts follow (vectors check 0 mismatches) |
| FZ-04 | Medium | program, verifier | "epoch proofs = batch proofs" could not hold with AP-15: the epoch leaf committed a cosign count, not the set | closed: `APOSTILLE-BATCH-2` with signers_hash (8774b38); E1 green in the model and on chain |
| FZ-05 | Medium | program | `post_batch` could evict a ring root whose epoch was not folded (receipts lose on-chain verify for good) | closed: `FoldFirst` (seen on chain in every run) |
| FZ-06 | Low | program, verifier | CONTRACT §1 cosign entry 80 B vs state.rs 88 B (then 120 B): a BatchLog made at the CONTRACT size would be refused, the verifier read the wrong entries | closed: CONTRACT 120 B, log/lib 120 B |
| FZ-07 | High | program | committed 8774b38 could not `init_config` at all (launch `epoch_batches` 576 > RING/2 = 512, also in the quick build) | closed: ee59a8e (AP-30, 512) |
| FZ-08 | Low | program | `verify` returns `signers` and `signers_bond` only while the cosign ring (64 batches at launch) holds the batch; older receipts and every epoch-path verify report an empty set and bond 0 although `signers_hash` is there. Option: accept the cosigners' Witness accounts in order and check them against `signers_hash` | open (by design per CONTRACT §2; consumers that weigh bonds must verify young receipts) |
| FZ-09 | Medium (interop) | verifier | log/lib `sampleIndex` was still `COSIGN-1` after program f80f968 | closed: ebcd030 |
| FZ-10 | Low | program | `prove_omission` and a head-vs-chain `prove_equivocation` need the batch in the ring (`NotInRing`): once the ring (1,024 batches ≈ 1.8 days at launch) moves on, a substituted leaf in an old batch can no longer be proven although its epoch commits the root. Option: accept an `EpochProof` (batch leaf → Epoch.root) in both, as `verify` does | open (seen on chain: NotInRing probes) |
| FZ-11 | Medium | program | `register_witness(owner, bond)` takes any `owner`. With owner = the witness's own PDA (`close` refuses WrongRecipient), a sysvar or the program id (ConstraintMut: not writable), `close_witness` can never succeed, even by the admin while closing; `close_config` then stays StillLive and `wind-down.mjs` stops at that witness (rc 1, 22 accounts left in the drill). Costs the griefer only witness_bond (0.1 SOL at launch), blocks the one-run close for good (fix needs an upgrade). Fix: refuse owner = witness PDA, program-owned, executable or sysvar accounts at registration, and/or let the admin close a witness while closing by paying its owner's due to the dev/treasury when the owner cannot take lamports | open |
| FZ-12 | Medium | program | a notary retired straight from **proposed** (never activated: no notary_delay served, no measurement activation, no vouches) still settles tabs (`settle` accepts N_RETIRED) and its ops payer draws (`draw_ops` accepts N_RETIRED). A grade A proposal (measurement only proposed) retired at once settles min_grade A tabs. Bypasses the notice + quorum of trust point 5 for money. 3–4 hits per run. WIP A2-07 (uncommitted) bounds retired settles by `retire_settle_slots` but still admits a never-activated one. Fix: keep `activated_slot != 0` (or a was_active flag) as a condition for settle/draw on a retired notary | open |
| FZ-13 | Low | program | `refresh_exempt` is permissionless: anyone re-points an owner's exemption to another of the owner's tabs (the owner's calls on the first tab become paid at the gateway). Seen 2–3 times per walk | fixed in WIP as A2-02 (owner signs), uncommitted |
| FZ-14 | Low | program | one witness key vouches twice for one proposed notary: vouch → request_leave → close after witness_unbond → re-register the same key (new index) → vouch again; `vouch_n` 2, weight doubled from one key and one bond (the drill used set_genesis to skip vouch_age; without it the window is witness_unbond + vouch_age, ~3 days at launch, while the notary stays proposed). Fix: dedupe vouches by witness key, not index | open |
| FZ-15 | Low | program (ops) | `wind-down.mjs`: `ap.fetch` swallows every error, so a config that cannot be read (RPC error, or the IDL on disk ahead of the deployed program, as happened here when program/idl moved to e50e888) prints "no config: the program state is already closed", skips every step and exits 0 with "WARNING: the program still owns 29 account(s)". Fix: tell "account missing" (getAccountInfo null) from a read/decode error, and exit non-zero whenever program accounts remain | open |

Notes (not failures): a root does not bind its size (M4: verifiers must take size from chain, all do); an interior node verifies as a
leaf at a shifted position (M7: the program hashes receipt bytes and fixes (index, size) from chain); the gateway commits an OpenAI
stream that lost only `[DONE]` as complete (content whole; CONTRACT §4 says `incomplete` when there is no terminal event, gateway owner to
decide); the log encoder wraps a u32 overflow instead of refusing (only fed decoded values).

## What the on-chain driver covers
init_config and set_params (quick windows), register_witness, propose_notary with a client-made BatchLog, activate_notary, open_tab,
settle (Ed25519 settle message, clamping to balance/daily cap/max_settle), post_batch (Ed25519 head), cosign (SlotHashes seed, sample
proof), fold_epoch (after `FoldFirst`), verify by simulation through the ring and the epoch with return data compared field by field,
request_close / close_tab, claim_witness, withdraw_treasury, draw_ops, and real faults (equivocation or omission, then late) with the
bounty, the forfeit and the fund compared with the model; probes for every F1 case, corrupted heads, non-sample cosigns, a settle for
another generation, the same fault twice. After every 10 steps every account is compared with the model (L1–L6).
Round 2 (`drive2.mjs`) covers grade A notaries, the holder exemption, witness leave/unbond, retire/withdraw_bond, the consumer's CPI, devx's
examples and the wind-down (above).
