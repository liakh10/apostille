# Apostille: the shared contract

Every byte other parts code against. Moved here from `_x/flagship3/CONTRACT.md` at the program's first commit. **Edit only your own
section**, add a dated line at its end, post one line on `_x/flagship3/BOARD.md`. When two sections clash, ask the lead.
**The canonical bytes are `program/test/vectors.json`** (written by `program/test/vectors.mjs` from `program/lib/bytes.mjs`, replayed on
chain by the program suite). Every part checks itself against that file; this text explains it.

| § | section | owner | status |
|---|---|---|---|
| 0 | Conventions (encodings, hashing, domain tags, versioning) | program | fixed |
| 1 | Accounts and PDAs (seeds, layouts, sizes, rent) | program | fixed (IDL `program/idl/apostille.json`) |
| 2 | Instructions, params with hard caps, errors, events, `verify` return data | program | fixed (IDL) |
| 3 | Receipt APOSTILLE-1, promise, head, settle message, batch leaf (exact bytes) | program (bytes) + gateway (fields) | fixed, vectors |
| 4 | Canonicalisation per provider and endpoint, salts, test vectors | gateway | gateway/ |
| 5 | Attestation: quote format, report_data binding, measurement registry, grades, closing rules | gateway + verifier | see BOARD |
| 6 | Log store, batch publication, Merkle tree, proofs (inclusion, epoch), consistency | verifier | see BOARD |
| 7 | Witness protocol (fetch, checks, sample derivation, cosign, vouch) | verifier | see BOARD |
| 8 | Tabs, tokens, x402 `upto`, metering, settle rules, holder exemption | program (on chain, below) + gateway (meter) | on-chain half fixed |
| 9 | Public API v1 (OpenAPI 3.1), rate limits, caching | devx | api/v1 |
| 10 | SDK, CLI, MCP tools, skill, `llms.txt` | devx | sdk/ |
| 11 | Site routes, receipt page and card, Register rows, design tokens | site | site/ |
| 12 | Security disclosures, known issues, audit/fuzz ids (`AP-NN`, `FZ-NN`) | audit + fuzz | audit/, fuzz/ |

Program id (local and planned mainnet): `3JxefZgJaz6XTuzcZ9qvBQbBnBDTVWsebvtgANr9cuym`. Example consumer: `HEP4psQTmkaLoG4DRwcnFAGHET5y4Teeni21u2FoWxYz`.

## §0 Conventions
- Hashes: SHA-256. Merkle trees: RFC 6962 / RFC 9162 (leaf hash `sha256(0x00 ‖ data)`, node `sha256(0x01 ‖ left ‖ right)`, split at the
  largest power of two below n; inclusion proofs verified by RFC 9162 §2.1.3.2). A tree has at least one leaf.
- Signatures: Ed25519. On chain only through the Ed25519 precompile instruction placed right before the instruction that uses it, in the
  one layout `web3.Ed25519Program.createInstructionWithPublicKey` builds: 1 signature, padding 0, all three instruction indexes 0xFFFF,
  key at 16, signature at 48, message at 112 with exactly the expected length, nothing after it. Anything else is refused.
- Domain tags (ASCII, no length prefix, no NUL), concatenated raw:

| tag | length | used for |
|---|---|---|
| `APOSTILLE-1` | 11 | receipt leaf |
| `APOSTILLE-PROMISE-1` | 19 | promise message |
| `APOSTILLE-HEAD-1` | 16 | signed batch head = what `post_batch` posts |
| `APOSTILLE-SETTLE-1` | 18 | the notary's signed meter = what `settle` applies |
| `APOSTILLE-BATCH-2` | 17 | batch leaf folded into an epoch (v2 commits the cosigner set, FZ-04) |
| `APOSTILLE-COSIGN-1` | 18 | cosign sample index |
| `APOSTILLE-NOTARY-1` | 18 | attestation report_data binding |
| `APOSTILLE-TAB-1` | 15 | tab token (gateway, §8 meter half) |

- Integers little-endian; pubkeys 32 raw bytes; strings u8-length-prefixed UTF-8 (≤ 64 bytes). Instruction args and accounts are Borsh
  (Anchor), as the IDL says. The receipt is **not** Borsh: its strings carry a u8 length (below).
- All windows in slots, counted from on-chain slots; no clock times anywhere.
- Transactions read with `maxSupportedTransactionVersion: 1`. No account scans in product code: the indexer follows program events;
  holder checks take the token account explicitly.
- Every change to a byte layout bumps its tag's version and the vectors.

## §1 Accounts and PDAs
All Anchor accounts (8-byte discriminator first; fields in the IDL). Rent at 6,960 lamports/byte incl. the 128-byte overhead.

| account | seeds | size | rent (SOL) | who pays, who gets it back |
|---|---|---|---|---|
| `Config` | `["config"]` | IDL | ~0.006 | admin at init → dev at `close_config` |
| `Pool` ×3 | `["pool", [kind]]` kind 1 witness pool, 2 Fidelity Fund, 3 treasury | 34 | ~0.0011 each | admin → dev |
| `Measurement` | `["measurement", digest]` | IDL | ~0.0017 | admin → admin |
| `Notary` | `["notary", key]` | IDL | ~0.0037 | admin → admin; its bond + ops earnings → its ops payer |
| `BatchLog` | **no PDA**: a client-made account (`SystemProgram.createAccount`, owner = program, exact size below), bound at `propose_notary`, its address in `Notary.batch_log` | 8 + 64 + RING·88 + CRING·88 = 95,816 at launch | launch ≈ 0.668 | admin → admin |
| `Epoch` | `["epoch", notary key, n u64]` | IDL | ~0.0017 | the crank caller → it |
| `Witness` | `["witness", key]` | IDL | ~0.0015 + bond | the witness key → its owner |
| `Tab` | `["tab", owner, id u64]` | IDL | ~0.0035 + deposit | owner → owner |
| `Holder` | `["holder", owner]` | IDL | ~0.0015 | refresh caller → it |

`BatchLog` layout (launch RING = 1024, CRING = 64; quick test build RING = 16, CRING = 8): discriminator 8 · header 64 (`notary` 32,
`ring_len` u32, `cring_len` u32, reserved 24) · RING batch entries at `72 + (seq % RING)·88`: `seq u64 @0 · root [32] @8 · size u32 @40 ·
cosigns u8 @44 · state u8 @45 (1 posted) · pad 2 · posted_slot u64 @48 · signers_hash [32] @56` · then CRING cosign entries at
`72 + RING·88 + (seq % CRING)·88`:
`seq u64 @0 · signers [u32; 16] @8 (witness indexes in cosign order) · n u8 @72 · earned u8 @73 · pad 6 · budget u64 @80`. A ring slot is overwritten only
after the epoch of its old batch is folded (`FoldFirst`); epochs ≤ RING/2 batches.

## §2 Instructions, caps, errors, return data
The IDL is the list (args, accounts, errors, events). Rules that are not visible in it:
- **Params** (`Config.params`, launch values / hard caps): fee_per_call 50,000 / ≤ 5,000,000 · split 5500/1500/2000/1000 bps (sum 10,000,
  fidelity ≥ 1,000, witness ≥ 500, treasury ≤ 2,000) · exempt_quota 2,000 / ≤ 100,000 · holder_min 1,000,000 whole tokens · exempt_slots,
  day_slots 216,000 · tab deposit 0.001..100 SOL (cap 1,000) · max_settle 1 SOL · close_delay 9,000 · batch_slots 150 · max_leaves 4,096 /
  ≤ 16,384 · max_merge_slots 600 · cosign_window 1,500 · cosign_k 7 · witness_quorum 3 · epoch_batches 512 (64..RING/2, AP-30) ·
  measurement_delay 216,000 · notary_delay 9,000 (floors 9,000) · vouch_quorum 2 · fault_bps 1,000 (≤ 2,500) · fault_cap 10 SOL (0.1..100) ·
  bond_target 2 SOL · unbond_slots 432,000 · witness_bond 0.1 SOL · witness_unbond 216,000 · vouch_min_bond 0.1 SOL · vouch_age 432,000 ·
  vouch_weight_cap 1 SOL · vouch_quorum_bond 0.2 SOL. A tab keeps its fee from its opening (a cut reaches it, a rise does not); a notary
  keeps `epoch_batches` and `max_merge_slots` from its proposal.
- **Authentication:** `post_batch` and `settle` are submitted by any payer and authenticated by the notary's Ed25519 signature over the
  head / settle message (§3) in the instruction right before; the enclave key never signs a Solana transaction. Faults the same way.
- **Notary life:** proposed → (notary_delay; grade A also an active measurement and a quorum: ≥ vouch_quorum vouches weighing ≥
  vouch_quorum_bond, each weight min(bond, vouch_weight_cap) from witnesses with bond ≥ vouch_min_bond and age ≥ vouch_age or genesis, one
  genesis witness while `genesis_required`) → active → retired (bond back after unbond_slots) or faulted.
- **Faults** (AP-14, AP-24): proofs stay open on a faulted notary for an earlier seq; `fault_seq = min`; batches with seq ≥ fault_seq never
  verify. On every proof the notary's bond and unwithdrawn ops earnings move into the Fidelity Fund, then the bounty
  `min(fault_cap, fund_before·fault_bps, forfeited)` is paid from the fund: the fund never shrinks on a fault; a notary with nothing to
  forfeit yields no bounty.
- **Witness pay** (AP-26): the witness share of every settle accrues to the settling notary (`Notary.witness_accrued`); each batch it
  posts takes all of it as the batch's budget (cosign entry); each of the first cosign_k cosigners earns budget / cosign_k. A batch posted
  with nothing settled since pays witnesses 0; the unearned rest returns to the notary's accrual when the cosign entry is reused.
- **`verify` return data** (Borsh `VerifyResult`, set by the program, read it with `get_return_data` and **check the program id**):
  version u8 · leaf [32] · grade u8 (the Notary's registered grade) · notary · notary_faulted bool · batch_seq u64 · leaf_index u32 ·
  batch_size u32 · after_slot u64 · before_slot u64 (posted slot) · witnesses u8 · witnessed bool (≥ witness_quorum) ·
  signers_hash [32] · via_epoch bool ·
  signers_known bool · signers Vec<u32> (witness indexes; known while the cosign ring holds the batch) · signers_bond u64 (sum of bonds of
  the cosigners passed as remaining Witness accounts) · provider_id u16 · endpoint_id u16 · model_requested_hash [32] ·
  model_reported_hash [32] (sha256 of the strings' bytes) · request_commit · response_commit · usage_in u32 · usage_out u32 · tab · flags u16.
  Fails: proposed notary, seq ≥ fault_seq, grade bits above the notary's, after_slot > batch slot, unknown batch, bad proof, no epoch
  when the ring no longer holds the batch.

## §3 Bytes (APOSTILLE-1)
**Receipt** (fixed order; 277 bytes + the two model strings, ≤ 405):
```
version u8 = 1 · notary [32] · batch_seq u64 · leaf_index u32 · provider_id u16 · endpoint_id u16 ·
model_requested (u8 len ‖ utf8 ≤ 64) · model_reported (u8 len ‖ utf8 ≤ 64) · request_commit [32] · response_commit [32] ·
usage_in u32 · usage_out u32 · provider_request_id_hash [32] · tls_spki_hash [32] · after_blockhash [32] · after_slot u64 ·
t_start_ms u64 · t_end_ms u64 · tab [32] (zero = none) · flags u16
flags: bit0 streamed · bit1 salted · bit2 published · bits3-4 grade claimed (0 B, 1 A, 2 A+; 3 invalid) · bit5 upstream_error ·
       bit6 exempt · bit7 x402 · bits 8-15 reserved, zero
```
Decoders refuse: version ≠ 1, a string > 64 bytes, trailing bytes, reserved bits, grade 3.
```
leaf        = sha256(0x00 ‖ "APOSTILLE-1" ‖ receipt)                                                       (RFC 6962 leaf)
promise msg = "APOSTILLE-PROMISE-1" ‖ program_id ‖ notary ‖ u64 batch_seq ‖ u32 leaf_index ‖ leaf ‖ u64 issue_slot        135 B
head msg    = "APOSTILLE-HEAD-1" ‖ program_id ‖ notary ‖ u64 seq ‖ u32 size ‖ root ‖ u64 first_after_slot ‖ u64 last_after_slot  140 B
settle msg  = "APOSTILLE-SETTLE-1" ‖ program_id ‖ tab ‖ u64 generation (= Tab.opened_slot) ‖ u64 paid_calls ‖ u64 exempt_calls ‖
              u64 tokens_in ‖ u64 tokens_out ‖ meter_root                                                              154 B
batch leaf  = sha256(0x00 ‖ "APOSTILLE-BATCH-2" ‖ u64 seq ‖ u32 size ‖ root ‖ u64 posted_slot ‖ u8 cosigns ‖ signers_hash)
signers_hash: h0 = 32 zero bytes, h(i+1) = sha256(h(i) ‖ witness_pubkey(i)) in cosign order (kept per batch in the ring)
sample      = u32_le(sha256("APOSTILLE-COSIGN-1" ‖ root ‖ witness_pubkey)[0..4]) mod size
report_data = sha256("APOSTILLE-NOTARY-1" ‖ program_id ‖ notary)   (first 32 bytes of the quote's report_data; rest zero)
```
- The promise's `issue_slot` is when the leaf became final (after the last upstream byte); the batch is due on chain by
  `issue_slot + max_merge_slots` (`prove_late`; an issue slot in the future is itself a fault).
- `prove_equivocation`: two signed heads of one seq with different (size, root), or one whose (size, root) differs from the chain.
- An epoch n of a notary = seqs [n·E, n·E + E), E = the notary's `epoch_batches`; epoch root = RFC 6962 over the batch leaves in seq
  order; position of a batch in its epoch = seq − n·E. Verifying an old receipt: batch path (leaf → batch root) + epoch path (batch leaf →
  Epoch.root), with the batch's size, posted_slot, cosigns and signers_hash (`EpochProof`).
- `cosign(seq, receipt, proof)`: the witness shows the full receipt bytes at the sample index and its path.

## §8 Tabs and settle (on-chain half)
- `Tab` holds lamports = rent + deposit − settled, always. `min_grade` (0..2) chosen at open: only notaries of that grade or above settle
  it. A settle applies the notary's signed cumulative meter (per notary, up to 4 notaries per tab): paid calls are charged
  `min(tab.fee, config fee)` each, as many as fit in min(deposit − settled, daily_cap − spent_today, max_settle); the rest stays for a
  later settle. Exempt calls need the owner's `Holder` account (remaining account 0) pointing at this tab and refreshed within a day; the
  quota is per owner per day (AP-13). A replayed message moves nothing; a reopened tab has a new generation (AP-12).
- Split of a settled amount: ops = ⌊a·5500/10⁴⌋ to the settling notary's account (bond until bond_target, then ops earnings drawn by
  its ops payer), witnesses ⌊a·1500/10⁴⌋, Fidelity Fund ⌊a·2000/10⁴⌋, treasury the rest. Vectors: `fee_splits`.
- `request_close` → `close_tab` after close_delay (permissionless; a final settle may land in the window); everything left to the owner.
- `refresh_exempt`: the owner's token account of the root mint (SPL Token or Token-2022, mint/owner/amount read by hand) with ≥ holder_min
  whole tokens points the owner's one `Holder` at a tab until now + exempt_slots.

Changes:
- 2026-12-02 · program · first version: §0–§3, §8 on-chain; promise 135 B (AP-01/02), head 140 B (gateway's form), settle message, Ed25519
  authentication of post_batch/settle, AP-11/12/13/14/15/24/26.
- 2026-12-02 · program · batch leaf v2 `APOSTILLE-BATCH-2` with signers_hash (FZ-04); ring entry 88 B; cosign ring 64; verify returns
  signers_hash.
- 2026-12-02 · program · AP-30 epoch_batches 512 at launch (≤ RING/2); AP-26 witness budget per batch from settled fees (cosign_bps gone);
  cosign entry 88 B with budget; BatchLog 95,816 B.
