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
Not covered yet: grade A notaries (measurements, vouches), holder exemption (`refresh_exempt`, exempt calls), witness leave/unbond,
retire/close_* wind-down, the example consumer's CPI (the program's own suite and the lab cover it).
