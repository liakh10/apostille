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
| 4 | Canonicalisation per provider and endpoint, salts, test vectors | gateway | fixed below, vectors `gateway/test/vectors/` |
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
| `APOSTILLE-PROMISE-2` | 19 | promise message (v2: + cluster domain, A2-09) |
| `APOSTILLE-HEAD-2` | 16 | signed batch head = what `post_batch` posts (v2: + domain) |
| `APOSTILLE-SETTLE-2` | 18 | the notary's signed meter = what `settle` applies (v2: + domain) |
| `APOSTILLE-RESERVE-1` | 19 | a notary's signed reservation of a tab's deposit (A2-04) |
| `APOSTILLE-BATCH-2` | 17 | batch leaf folded into an epoch (v2 commits the cosigner set, FZ-04) |
| `APOSTILLE-COSIGN-2` | 18 | cosign sample index (v2: seeded by a slot hash after the post, AP-16) |
| `APOSTILLE-NOTARY-1` | 18 | attestation report_data binding |
| `APOSTILLE-TAB-2` | 15 | tab token (gateway, §8 meter half; v2 binds program id and domain) |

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
| `BatchLog` | **no PDA**: a client-made account (`SystemProgram.createAccount`, owner = program, exact size below), bound at `propose_notary`, its address in `Notary.batch_log` | 8 + 64 + RING·96 + CRING·120 = 106,056 at launch | launch ≈ 0.739 | admin → admin |
| `Epoch` | `["epoch", notary key, n u64]` | IDL | ~0.0017 | the crank caller → it |
| `Witness` | `["witness", key]` | IDL | ~0.0015 + bond | the witness key → its owner |
| `Tab` | `["tab", owner, id u64]` | IDL | ~0.0035 + deposit | owner → owner |
| `Holder` | `["holder", owner]` | IDL | ~0.0015 | refresh caller → it |

`BatchLog` layout (launch RING = 1024, CRING = 64; quick test build RING = 16, CRING = 8): discriminator 8 · header 64 (`notary` 32,
`ring_len` u32, `cring_len` u32, reserved 24) · RING batch entries at `72 + (seq % RING)·96`: `seq u64 @0 · root [32] @8 · size u32 @40 ·
cosigns u8 @44 · state u8 @45 (1 posted) · pad 2 · posted_slot u64 @48 · signers_hash [32] @56 · bond_sum u64 @88` · then CRING cosign entries at
`72 + RING·96 + (seq % CRING)·120`:
`seq u64 @0 · signers [u32; 16] @8 (witness indexes in cosign order) · n u8 @72 · earned u8 @73 · pad 6 · budget u64 @80 · seed [32] @88` (zero until the first cosign). A ring slot is overwritten only
after the epoch of its old batch is folded (`FoldFirst`); epochs ≤ RING/2 batches.

## §2 Instructions, caps, errors, return data
The IDL is the list (args, accounts, errors, events). Rules that are not visible in it:
- **Params** (`Config.params`, launch values / hard caps): fee_per_call 50,000 / ≤ 5,000,000 · split 5500/1500/2000/1000 bps (sum 10,000,
  fidelity ≥ 1,000, witness ≥ 500, treasury ≤ 2,000) · exempt_quota 2,000 / ≤ 100,000 · holder_min 1,000,000 whole tokens · exempt_slots,
  day_slots 216,000 · tab deposit 0.001..100 SOL (cap 1,000) · max_settle 1 SOL · close_delay 9,000 · batch_slots 150 (for the gateway; not enforced on chain, A2-01) · max_leaves 4,096 /
  ≤ 16,384 · max_merge_slots 600 · cosign_delay 2 (1..32) · cosign_window 450 (≤ 480, inside SlotHashes) · cosign_k 7 · witness_quorum 3 · epoch_batches 512 (64..RING/2, AP-30) ·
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
- **Witnesses** (FZ-11, FZ-14): a witness's owner must be a wallet (system account); a witness registered after a notary's proposal
  cannot vouch for it. Disclosed: a vouch counts as given; a witness that leaves later still counts in the quorum it helped reach.
- **Activation** (FZ-12): settle and draw_ops need a notary that was activated (retired straight from proposed it never was).
- **Fidelity Fund:** it pays every proven fault while the program runs (the bounty rule above). Nothing else is promised about it.
- **Retired notaries** (A2-07): settle only within retire_settle_slots (9,000) after retire_notary; their witness share (and the
  accrual unassigned at retirement) goes to the treasury. `free_meter` (permissionless) frees a tab's meter slot of a faulted notary, or
  of a retired one after that window (A2-05). Admin closing (`close_notary`) needs no unbond wait (disclosed, A2-13).
- **Free batches** (A2-18): a batch posted with a zero witness budget (nothing settled since the notary's previous batch) is refused
  sooner than min(batch_slots, the notary's max_merge_slots) / 2 after the previous such batch (A2-11), unless it is full
  (max_leaves, FZ-18); `verify` returns the batch's `witness_budget`.
- **Witness pay** (AP-26): the witness share of every settle accrues to the settling notary (`Notary.witness_accrued`); each batch it
  posts takes all of it as the batch's budget (cosign entry); each of the first cosign_k cosigners earns budget / cosign_k. A batch posted
  with nothing settled since pays witnesses 0; the unearned rest returns to the notary's accrual when the cosign entry is reused.
- **`verify` and `notary_status` return data**: the stable external interface, §3 below.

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
promise msg = "APOSTILLE-PROMISE-2" ‖ program_id ‖ domain ‖ notary ‖ u64 batch_seq ‖ u32 leaf_index ‖ leaf ‖ u64 issue_slot  167 B
head msg    = "APOSTILLE-HEAD-2" ‖ program_id ‖ domain ‖ notary ‖ u64 seq ‖ u32 size ‖ root ‖ u64 first_after_slot ‖
              u64 last_after_slot                                                                                     172 B
settle msg  = "APOSTILLE-SETTLE-2" ‖ program_id ‖ domain ‖ tab ‖ u64 generation (= Tab.opened_slot) ‖ u64 paid_calls ‖
              u64 exempt_calls ‖ u64 tokens_in ‖ u64 tokens_out ‖ meter_root                                          186 B
reserve msg = "APOSTILLE-RESERVE-1" ‖ program_id ‖ domain ‖ tab ‖ u64 generation ‖ u64 reserved (cumulative lamports)     131 B
domain      = Config.domain = the cluster's genesis hash (32 bytes), set by init_config (A2-09); vectors use mainnet-beta's
batch leaf  = sha256(0x00 ‖ "APOSTILLE-BATCH-2" ‖ u64 seq ‖ u32 size ‖ root ‖ u64 posted_slot ‖ u8 cosigns ‖ signers_hash)
signers_hash: h0 = 32 zero bytes, h(i+1) = sha256(h(i) ‖ witness_pubkey(i)) in cosign order (kept per batch in the ring)
sample      = u32_le(sha256("APOSTILLE-COSIGN-2" ‖ seed ‖ root ‖ witness_pubkey)[0..4]) mod size
seed        = the SlotHashes hash of the oldest slot ≥ posted_slot + cosign_delay (cosigns open at slot > posted_slot + cosign_delay;
              the first cosign stores the seed in the batch's cosign entry, later witnesses read it there)
report_data = sha256("APOSTILLE-NOTARY-1" ‖ program_id ‖ notary)   (first 32 bytes of the quote's report_data; rest zero)
```
- The promise's `issue_slot` is when the leaf became final (after the last upstream byte); the batch is due on chain by
  `issue_slot + max_merge_slots` (`prove_late`; an issue slot in the future is itself a fault).
- `prove_equivocation`: two signed heads of one seq with different (size, root), or one whose (size, root) differs from the chain.
- An epoch n of a notary = seqs [n·E, n·E + E), E = the notary's `epoch_batches`; epoch root = RFC 6962 over the batch leaves in seq
  order; position of a batch in its epoch = seq − n·E. Verifying an old receipt: batch path (leaf → batch root) + epoch path (batch leaf →
  Epoch.root), with the batch's size, posted_slot, cosigns and signers_hash (`EpochProof`).
- `cosign(seq, receipt, proof)`: the witness shows the full receipt bytes at the sample index and its path.

**Second signature (off chain only).** `pq msg = "APOSTILLE-PQ-1" ‖ promise msg`, 181 B, signed with SLH-DSA-SHA2-128s (FIPS 205, pure mode,
empty context): public key 32 B, signature 7,856 B. Bundles carry `pq_alg: "SLH-DSA-SHA2-128s"` and `pq_sig` (base64); the log keeps
`<notary>/<seq>/pq/<leaf_index>.sig`. A bundle verifies only when both signatures are right; the public key is pinned by the verifier
(`pqKey`, `APOSTILLE_PQ_PUB`, `PQ_KEY` in config.js) and never taken from the bundle. The program does not read it.

## §4 Canonicalisation, salts, receipt fields (gateway)
Vectors: `gateway/test/vectors/canon.json` (every shape, stream and buffered, fixed salt; `node gateway/scripts/vectors.mjs --check`) and
two live captures `gateway/test/vectors/live-anthropic-{buffered,stream}.json` (real Claude Haiku 5.5 through the gateway).
- **Tables.** provider_id: 1 anthropic (api.anthropic.com), 2 openai (api.openai.com), 3 google (generativelanguage.googleapis.com),
  4 xai (api.x.ai), 5 openrouter (openrouter.ai/api). endpoint_id = the API shape: 1 `anthropic.messages`, 2 `chat.completions`,
  3 `responses`, 4 `google.generateContent` (stream or not is flag bit0, not an endpoint).
- **Routes** (gateway, any of them also behind `/t/<tab-token>/`): `/v1/messages` and `/anthropic/v1/messages` (1,1),
  `/anthropic/v1/chat/completions` (1,2), `/openai/v1/chat/completions` (2,2), `/openai/v1/responses` (2,3),
  `/google/v1beta/models/<m>:generateContent|streamGenerateContent` (3,4), `/google/v1beta/openai/chat/completions` (3,2),
  `/xai/v1/chat/completions` (4,2), `/xai/v1/responses` (4,3), `/xai/v1/messages` (4,1), `/openrouter/v1/chat/completions` (5,2),
  `/openrouter/v1/responses` (5,3). Unsealed helpers (model lists, count_tokens) pass through with `Apostille-Sealed: no`.
- **Strict JSON in.** A request body must parse under: UTF-8 without BOM, no duplicate keys, no `__proto__` key, no lone surrogate, no
  integral number with |n| > 2^53−1 in any notation, nesting ≤ 128. Otherwise HTTP 400 and nothing goes upstream. The upstream receives
  exactly the caller's bytes; the commit covers their strict parse (AP-08).
- **request_commit** = sha256("APOSTILLE-REQ-1" ‖ salt[32] ‖ JCS(RequestEnvelope)), RequestEnvelope =
  `{v:1, provider, endpoint, model, headers, query, body}`: `model` = body.model (Google: the path model); `headers` = only the semantic
  ones, lower-case (anthropic: `anthropic-version`, `anthropic-beta`; openai: `openai-beta`; others none); `query` = the raw URL query the
  upstream receives, decoded once, every parameter except the credential `key` (beta, alt kept); a repeated parameter is refused with
  400 (A2-15); `body` = the parsed body minus transport fields (`stream`; chat and responses also `stream_options`).
  Credentials (authorization, x-api-key, x-goog-api-key, api-key, cookie, query `key`) never enter a commit, a log line or a file.
- **response_commit** = sha256("APOSTILLE-RESP-1" ‖ salt[32] ‖ JCS(ResponseEnvelope)), ResponseEnvelope = `{v:1, status, body}`, or
  `{v:1, status, body_b64}` when the answer is not strict JSON, plus `error` (the stream's error event, verbatim) and `incomplete: true`
  (no terminal event, a cut stream, or a dropped hostile index) when they apply. Terminal events: Anthropic `message_stop`; chat a
  non-null `finish_reason` or `[DONE]` (a stream that lost only `[DONE]` is complete: its content is whole); Responses
  `response.completed|incomplete|failed`; Google a `finishReason`. A compressed answer is committed decoded.
- **What response_commit covers (AP-10):** the parsed answer, never the raw bytes on the wire; for a stream, the events assembled
  into the provider's non-streaming shape. Two streams that differ only in chunking, SSE comments, pings or whitespace commit alike; the
  receipt view says so (`response_commit_covers`).
- **Streams assemble** into the non-streaming shape (so a stream and a buffered answer of the same content commit alike; vectors check
  it). SSE parsed per WHATWG (CRLF/LF/CR, one leading BOM stripped, comments ignored) so chunk boundaries never matter.
  Anthropic: `message_start.message`, blocks by `content_block_start`; deltas: text/thinking/signature concatenate, `input_json_delta`
  concatenates then strict-parses into `input` at `content_block_stop` (unparseable → `input_json` verbatim), `citations_delta` appends;
  `message_delta.delta` fields replace, `usage` merges. Chat: top-level fields last-writer-wins, `object: "chat.completion"`, choices by
  index: role set, strings concatenate (content, refusal, reasoning...), tool_calls by index (id/type set, name and arguments
  concatenate, no `index` key), finish_reason last non-null, logprobs arrays concatenate, `usage` last non-null; `[DONE]` ends.
  Responses: the `response` object of the last event carrying one (terminal: completed / incomplete / failed). Google: candidates by
  index, parts appended then adjacent text-only parts with equal `thought` merged, other fields last-writer-wins. Indexes must be
  integers 0..4095 (AP-22). Google's non-SSE stream (a JSON array) assembles the same way.
- **Salt**: 32 bytes per call, random, or the caller's `Apostille-Salt: <64 hex>`; returned in `Apostille-Salt`; flag bit1 always set.
- **Other fields.** model_reported: anthropic/chat/responses `model`, Google `modelVersion`, OpenRouter `<model>@<provider>`; UTF-8 cut
  at a character boundary to 64 bytes. usage_in/out: anthropic input+cache_creation+cache_read / output; chat prompt / completion;
  responses input / output; Google promptTokenCount+toolUsePromptTokenCount / candidatesTokenCount+thoughtsTokenCount (absent → 0).
  provider_request_id_hash = sha256(utf8 id): header `request-id` (anthropic), `x-request-id` (openai, xai), else the response `id` /
  `responseId`; zero when none. tls_spki_hash = sha256(DER SPKI of the upstream leaf certificate) (zero only in the lab mock).
  after_blockhash/after_slot = the lowest-slot reading among ≥ 2 RPCs within 2 slots, at most 20 s old, else the call is refused (503,
  fail closed). flags: bit0 when the answer was streamed, bit2 on `Apostille-Publish: 1`, bit5 on non-2xx / error event / incomplete,
  bit6 holder-exempt tab call, bit7 x402.
- **Headers back.** `Apostille-Id` (16 random bytes, base58), `-Notary`, `-Grade`, `-Salt`, `-Request-Commit`, `-Receipt` (`/r/<id>`)
  before the first byte (streams: `Apostille-Sealed: pending`, AP-29; `Apostille-Status: sealed` comes in the trailer after signing); `-Seq`, `-Index`, `-Leaf`, `-Promise`, `-Issue-Slot`, `-Response-Commit` as headers on buffered answers and
  as HTTP trailers on streams; always at `GET /r/:id`. A cut upstream stream is cut for the caller too (sealed incomplete).
  `Apostille-Passthrough: 1` sends a call unsealed, explicitly (no receipt, no fee), and like the helper routes still needs a tab or an
  x402 payment (AP-28).

## §5 Attestation (gateway half; the verifier checks DCAP / SNP)
- Grade A: the notary key is generated in memory at boot inside a dstack TDX CVM; `report_data` = sha256("APOSTILLE-NOTARY-1" ‖ program_id ‖
  notary) ‖ 32 zero bytes (program vectors `notary_report_data`); the gateway refuses to start unless the quote carries exactly that and
  the event log replays to RTMR3. It writes `log/.data/<notary>/attestation/{platform, quote.bin, event_log.json}`; `GET /notary` serves the
  same. Grade B: key file (chmod 600), `platform` = `none`, every page says Grade B.
- Measurement (verifier's digest) = sha256("APOSTILLE-MEASURE-1" ‖ u8 1 ‖ MRTD ‖ RTMR0 ‖ RTMR1 ‖ RTMR2 ‖ compose_hash);
  `enclave/build.sh` builds the image twice (same digest), prints the image digest, compose_hash = sha256(app-compose.json) and the
  measurement; MRTD/RTMR0-2 of the dstack OS image go in `enclave/dstack-os.json` (provisional until recorded at launch).

## §8 Meter, tab tokens, x402 (gateway half)
- Tab token = base64url(tab32 ‖ session_pubkey32 ‖ u64 expires_slot ‖ sig64), sig = Ed25519(session key, "APOSTILLE-TAB-2" ‖ program_id ‖
  domain ‖ tab ‖ session_pubkey ‖ u64 expires_slot) (A2-09: domain = Config.domain, the cluster genesis hash); header `Apostille-Tab` or path `/t/<token>/…`. Accepted when sha256(session_pubkey) =
  Tab.session_key_hash, not expired, `close_at` = 0, the notary's grade ≥ `min_grade`, the notary ACTIVE on chain (else 503
  `notary_inactive`) with a meter slot it can use (A2-05, 402 `tab_meter_full`), and the call can be settled (A2-04/A2-16): the
  notary's unspent reservation on chain, Tab.meters[notary].reserved − charged, covers (its unsettled calls + calls in flight + 1) ×
  min(Tab.fee, Config fee_per_call); else 402 `tab_reserve` (a reservation can be taken), `tab_empty` (no deposit is free),
  `tab_daily_cap` (today's cap is reserved, A2-19) or `unsettled` (the notary holds its 500 calls, all unsettled). Also: unsettled calls
  ≤ `APOSTILLE_MAX_UNSETTLED` (4,000; 402 `unsettled`). Several notaries serve one tab, each inside its part. fee_per_call, day_slots
  and exempt_quota are read from the Config account (re-read every minute), never from the environment.
- Reservations: `GET /reserve` with the tab token (header or `/t/<token>/reserve`) answers `{needed, held, free, reserved, added,
  generation, reserve_msg, reserve_sig}`: the notary's signed cumulative reservation (§3 reserve msg, 131 B). The step is small and
  proportional (A2-16): min(`APOSTILLE_RESERVE_CALLS` 200, a quarter of the tab's free calls, at least 1) calls plus any shortfall,
  asked when less than half a step (at most `APOSTILLE_RESERVE_LOW_CALLS` 50 calls) of room is left, and never more than the program
  accepts: add ≤ min(deposit − settled − Σ unspent, daily_cap − spent_today, 500 × fee − own unspent) (§8 on-chain; vectors
  `gateway/test/vectors/reserve-rule.json`, `reserve_rule`). No offer (`needed: false`) when that leaves less than one call. Any payer
  submits `reserve` (the Ed25519 instruction before it). `GET /meter/:tab` carries the same offer as `reserve` (null when none) for
  tabs this gateway has served, so the settler tops up with its settles. Only a tab token holder can make a notary sign a first
  reservation of a tab.
- Notary status (A2-24): before every sealed call the gateway looks at its own Notary account, re-read every 3 s and before each batch
  closes; not ACTIVE (proposed, retired, faulted): 503 `notary_inactive`; unreadable for over 30 s: 503 `notary_status`. Nothing is
  sent upstream and no payment (tab, x402) is looked at.
- Backpressure (A2-23, FZ-18): posting lag = slots since the first issue slot of the oldest batch the chain does not hold yet
  (seq ≥ Notary.next_seq). Over `APOSTILLE_LAG_SOFT_SLOTS` (300) calls that settle nothing on chain (x402, holder-exempt, open) get
  503 `posting_lag` with Retry-After; over `APOSTILLE_LAG_HARD_SLOTS` (450) every sealed call does; `/healthz` shows the lag.
- Exempt (no fee, no reservation needed) when the owner's Holder (PDA ["holder", owner]) points at the tab, `until_slot + day_slots ≥ slot`, and used_today + the gateway's exempt calls today < quota.
- Meter per tab and generation (= Tab.opened_slot): paid_calls, exempt_calls, tokens_in, tokens_out, meter_root with m_0 = 0³²,
  m_n = sha256("APOSTILLE-METER-1" ‖ m_{n−1} ‖ leaf) over the tab's leaves in sealing order. `GET /meter/:tab` returns them with the signed
  settle message (§3, 186 B); any payer submits `settle` (the verifier's settler does: at close, past its threshold, daily).
- x402 `upto` (no tab): 402 challenge `{x402Version:1, accepts:[{scheme:"upto", network, maxAmountRequired, asset (SPL mint), payTo,
  extra:{delegate, decimals, payToAccount}}]}`; payment `X-PAYMENT` = base64(JSON {x402Version:1, scheme:"upto", network,
  payload:{transaction}}): a transaction signed by the token owner (fee payer) holding only ComputeBudget and one SPL ApproveChecked to
  the delegate for ≥ the price. Checked before the call (signatures, shape, mint, decimals, amount, replay, simulation); after the seal the
  gateway submits it and a TransferChecked of the actual fee; refused or unsealed calls move nothing. Leaf flag bit7, tab zero. The payment and the source's balance (price × calls in flight)
  are reserved before the first await (A2-06): one payment buys one call, however many times it is sent at once.

Changes (gateway): 2026-12-02 · gateway · §4, §5 gateway half, §8 gateway half written from the code (`gateway/src/`), vectors above;
AP-10 (what the response commit covers), AP-28 (no open relay), AP-29 (streams sealed only in the trailer); terminal events named (fuzz note);
audit 2: A2-04/05 (one notary per tab, meter slot), A2-06 (x402 reservation), A2-09 (domain in the tab token), A2-15 (raw query committed).
2026-12-03 · gateway · A2-04/A2-16 on program bb32e86: the one-notary-per-tab rule is replaced by per-notary reservations (`GET /reserve`,
`reserve` offer in `/meter/:tab`, admission inside reserved − charged); Tab decode with 52 B meters; `notary_inactive`.
Also (gateway behaviour, A2-08/A2-10): failed log writes retry, then the batch closes short with a signed head; auth from headers before
the body, body cap and timeout, per-address concurrency cap.
2026-12-03 · gateway · audit2 r3 / fuzz r3: offer inside the program's reserve rule (A2-19 daily cap at reserve, FZ-17 500 calls),
small proportional steps (A2-16), params from Config, notary status re-read (A2-24), backpressure on posting lag (A2-23, FZ-18).

### Stable external interface (for other programs)
Other programs read Apostille **only** through the return data of two read-only instructions, taken with `get_return_data` after
checking that its program id is Apostille's. **Never read the offsets of Apostille's accounts** (Notary, Tab, BatchLog…): account layouts
change between versions. Rules from the freeze on: any change of these bytes bumps the struct's `version`; new fields go only at the
end; a consumer checks `version` first. Offsets, sizes and lengths: `program/test/vectors.json` → `interface` (checked on chain by the
suite by reading the raw return data at those offsets).

`verify(receipt, proof, epoch_proof)` → **VerifyResult version 2**, 401 bytes, all fields fixed-size, little-endian:
```
version u8 @0 (= 2) · leaf [32] @1 · grade u8 @33 (the notary's registered grade) · notary [32] @34 · notary_index u16 @66 ·
notary_status u8 @68 (1 active, 2 retired, 3 faulted) · notary_faulted bool @69 · notary_fault_seq u64 @70 (u64::MAX when not faulted) ·
batch_seq u64 @78 · leaf_index u32 @86 · batch_size u32 @90 · after_slot u64 @94 · before_slot u64 @102 (posted slot) ·
via_epoch bool @110 · witnesses u8 @111 · witnessed bool @112 · witness_budget u64 @113 · signers_hash [32] @121 ·
signers_bond u64 @153 · signers_known bool @161 · signers_n u8 @162 · signers [u32; 16] @163 (witness indexes, rest zero) ·
provider_id u16 @227 · endpoint_id u16 @229 · model_requested_hash [32] @231 · model_reported_hash [32] @263 (sha256 of the strings) ·
request_commit [32] @295 · response_commit [32] @327 · usage_in u32 @359 · usage_out u32 @363 · tab [32] @367 · flags u16 @399
```
Fails (no return data): proposed notary, batch_seq ≥ the notary's fault seq, grade bits above the notary's, after_slot > batch slot,
unknown batch, bad proof, no epoch when the ring no longer holds the batch.

`notary_status()` (account: the Notary PDA `["notary", key]`) → **NotaryStatus version 1**, 79 bytes:
```
version u8 @0 (= 1) · notary [32] @1 · index u16 @33 · grade u8 @35 · status u8 @36 (0 proposed, 1 active, 2 retired, 3 faulted) ·
faulted bool @37 · fault_seq u64 @38 (u64::MAX when not faulted) · fault_slot u64 @46 · fault_kind u8 @54 (1 omission, 2 late,
3 equivocation) · next_seq u64 @55 · activated_slot u64 @63 · retired_slot u64 @71
```
A receipt is void when `batch_seq >= fault_seq`; a fault proven later lowers nothing below what was already void (fault_seq only goes
down), so re-check with `notary_status` whenever a later decision depends on it.

## §8 Tabs and settle (on-chain half)
- **Reservations** (A2-04, A2-16): a notary admits paid calls only up to what it reserved of the tab's deposit (`reserve`, its signed
  cumulative reservation). The rule (vectors `reserve_rule`), with add = reserved − Meter.reserved: add ≤ deposit − settled − the unspent
  reservations of every notary; this notary's unspent + add ≤ 500 calls' worth at min(tab fee, config fee) (FZ-17: no notary locks
  more of a tab); and the tab's **daily cap is taken here** (A2-19): reserved today + add ≤ daily_cap (`Tab.spent_today` = lamports
  reserved today). A settle never moves more than that notary's unspent reservation (`Meter.reserved − Meter.charged`) and does not
  look at the daily cap: a cap lowered by `set_tab` limits only future reservations. Several notaries serve one tab, each within its own part; a freed meter slot
  (`free_meter`) releases its unspent reservation.
- `Tab` holds lamports = rent + deposit − settled, always. `min_grade` (0..2) chosen at open: only notaries of that grade or above settle
  it. A settle applies the notary's signed cumulative meter (per notary, up to 4 notaries per tab): paid calls are charged
  `min(tab.fee, config fee)` each, as many as fit in min(deposit − settled, the notary's unspent reservation, max_settle); the rest stays for a
  later settle. Exempt calls are admitted when the owner's `Holder` account (remaining account 0) points at this tab and was refreshed
  within a day, up to the owner's daily quota (clamped, AP-13/A2-03); the rest are dropped (event `exempt_dropped`) and never block
  the paid part or the meter (A2-02). A replayed message moves nothing; a reopened tab has a new generation (AP-12).
- Split of a settled amount: ops = ⌊a·5500/10⁴⌋ to the settling notary's account (bond until bond_target, then ops earnings drawn by
  its ops payer), witnesses ⌊a·1500/10⁴⌋, Fidelity Fund ⌊a·2000/10⁴⌋, treasury the rest. Vectors: `fee_splits`.
- `request_close` → `close_tab` after close_delay (permissionless; a final settle may land in the window); everything left to the owner.
- Known issue AP-13 (residual, disclosed): the exemption checks the balance at `refresh_exempt` only; one bag moved between wallets can
  refresh several owners within exempt_slots. Bounded by the per-owner daily quota and exempt_slots; a snapshot rule is phase 1.5.
- `refresh_exempt` is signed by the tab owner (A2-02): the owner's token account of the root mint (SPL Token or Token-2022, mint/owner/amount read by hand) with ≥ holder_min
  whole tokens points the owner's one `Holder` at a tab until now + exempt_slots.

Changes:
- 2026-12-02 · program · first version: §0–§3, §8 on-chain; promise 135 B (AP-01/02), head 140 B (gateway's form), settle message, Ed25519
  authentication of post_batch/settle, AP-11/12/13/14/15/24/26.
- 2026-12-02 · program · batch leaf v2 `APOSTILLE-BATCH-2` with signers_hash (FZ-04); ring entry 88 B; cosign ring 64; verify returns
  signers_hash.
- 2026-12-02 · program · AP-30 epoch_batches 512 at launch (≤ RING/2); AP-26 witness budget per batch from settled fees (cosign_bps gone);
  cosign entry 88 B with budget; BatchLog 95,816 B.
- 2026-12-02 · program · AP-16 cosign sample seeded by the slot hash after the post (`APOSTILLE-COSIGN-2`, cosign_delay, cosign_window
  450); cosign entry 120 B; post_batch spacing (`TooSoon`); AP-31 example consumer pays only a signing claimer whose own tab paid the
  sealed call, request_commit required; AP-13 residual disclosed.
- 2026-12-02 · program · FZ-08 ring entry 96 B with bond_sum (signers_bond no longer needs Witness accounts); FZ-10 the three fault
  proofs take an `OldBatch` (root, size, posted_slot, cosigns, signers_hash, epoch path) + the Epoch account for a batch out of the ring;
  BatchLog 106,056 B. AP-34 example bounty checks the answer (staged response + expected verdict).
- 2026-12-02 · program · §2: the Fidelity Fund line (pays every proven fault while the program runs), per the lead's decision on closing.
- 2026-12-02 · program · audit2: A2-09 domain in promise/head/settle (tags -2, 167/172/186 B), init_config(domain); A2-01/A2-11 no on-chain
  batch spacing; A2-02/03 exempt never blocks paid, clamped quota, owner-signed refresh_exempt; A2-05 free_meter; A2-07 retired settle
  window + witness share to treasury; A2-12 example consumer: temperature 0 + exact verdict field; A2-13 disclosed.
- 2026-12-02 · program · A2-12 revised (Claude 5.5 refuses `temperature`): the example bounty pays only the FIRST sealed answer of its
  request_commit (earliest by after_slot, seq, index; `submit` opens a receipt, `contest` shows an earlier one without plaintext,
  `finish` after the challenge window); `"temperature":0` only when the bounty's flag asks for it (off by default).
- 2026-12-02 · program · fuzz round 2: FZ-11 owner_account (system-owned) in register_witness; FZ-12 activated notaries only settle /
  draw; FZ-14 vouch only by witnesses registered before the proposal; departed witnesses' vouches disclosed; FZ-15 wind-down exits non-zero
  while program accounts remain or the config cannot be read.
- 2026-12-02 · program · audit2 r2: A2-04/A2-16 per-notary reservations (`reserve`, APOSTILLE-RESERVE-1 131 B, Meter.reserved/charged);
  A2-18 free batches rate-limited, verify returns witness_budget.
- 2026-12-03 · program · stable external interface: VerifyResult version 2 (401 B, fixed offsets, notary index/status/fault_seq inside),
  new read-only `notary_status` (NotaryStatus version 1, 79 B); vectors `interface`; rules: version bump on any change, append only.
- 2026-12-03 · program · fuzz round 3 + audit2 round 3, interface unchanged: FZ-16 tab tag `APOSTILLE-TAB-2` in the table and vectors;
  FZ-17 a notary's unspent reservation ≤ 500 calls' worth; FZ-18 a full batch is exempt from the free-batch rate limit; A2-19 the
  daily cap is taken at reserve; A2-11 free-batch wait ≤ half the notary's merge window; example bounty: A2-20 an opened submit
  replaces an unopened entry of the same receipt, A2-21 order by (after_slot, leaf) and a creator `cancel` after the deadline.
