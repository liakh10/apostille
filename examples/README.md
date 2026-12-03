# Open CPI examples

Three Solana programs that require a sealed model answer before they act. Each one CPIs `apostille::verify`, checks that the return
data came from the Apostille program (Anchor's `Return::get` does not), and takes grade, witness count and faulted flag from the return
data, never from the receipt it was handed.

| example | where | what it does |
|---|---|---|
| bounty | `program/programs/consumer` (program part) | escrow for a fixed question: the earliest sealed answer decides (submit, contest, finish after a challenge window); it pays the claimer whose own tab paid the call, only if that first answer is the expected verdict |
| agent treasury | `examples/programs/treasury` | an agent spends only when the named model, asked the exact request fixed in the proposal (`request_commit`, required), wrote `APPROVE <spend_id> <recipient> <lamports>` after the spend was filed; the response is staged on chain and checked against `response_commit` |
| question resolver | `examples/programs/resolver` | a fixed request (known `request_commit`, caller-chosen salt) answered after `open_slot`; only **published** receipts count (their text is in the Register, so anyone can open them), including a published answer that is incomplete because its stream was cut (it opens as "unclear"); the earliest one wins: `submit` opens a receipt with its text, `contest` lets a third party show an earlier receipt with no text, and nothing is final while the earliest receipt shown is unopened; at `finalize`, after the challenge window since the last change, the program asks `apostille::notary_status` by CPI: a notary faulted at or before the answer's batch voids it and the question reopens, otherwise the answer is final |

Build: `anchor build` here (depends on `../program/programs/apostille` with the `cpi` feature). Unit tests: `cargo test`.
On chain: `zsh test/chain.sh start && node test/e2e.mjs; zsh test/chain.sh stop` (devx ports 46899…, the program's quick build, a
Grade B lab notary from the verifier part's DrillKit, batches posted by its batcher). The run covers:
- treasury: pays once on the sealed approval; refuses a 10x amount, an answer to another request, a decision sealed before the
  proposal, another model, the wrong recipient, a response that does not match the commit, and a replay;
- resolver: records a later YES, refuses another request and an answer sealed before the question opened, records an earlier
  answer with both markers as unclear, lets an earlier NO replace it, refuses a later one, finalizes only after the challenge window;
- resolver, the caller who opens only the answer it likes (audit2 A2-22): the earliest published answer on chain is NO, the caller
  opens its later YES; a third party shows the earlier receipt without any text (`contest`), the YES is dropped, `finalize` refuses
  while that receipt is unopened, the third party opens it from the public text, and NO becomes final; an even earlier unpublished
  call counts for nobody;
- resolver, the caller who cuts its own stream on an answer it dislikes (A2-22 residual): the cut receipt (published,
  `upstream_error`, model string present) counts, a third party contests with it, the caller's next sample is dropped, the cut answer
  opens as unclear whatever its partial text says and becomes final; a provider's own error (no model string) fails the policy; a second question whose notary is faulted
  inside the window (a real `prove_omission`) is voided at finalize and reopens, while the first question, answered from a batch
  before the fault seq, becomes final;
- the SDK on the program's real return data: `decodeVerifyResult` (version 2), `decodeNotaryStatus` (version 1) and `verifyOnChain`
  before and after the fault;
- the SDK's tab builders and its own sender on the real program: open a tab, the notary's signed `reserve` sent by a third-party
  payer (`reserveInstructions` + `payerSender`), a forged signature refused, top up, a second reservation, no reservation on a
  closing tab.

Both programs read `verify`'s return data as the stable interface asks: program id checked, `version == 2` checked, the 401-byte
prefix decoded (a later version only appends fields).

What a sealed answer proves: the named model, through a provider's API endpoint, returned exactly this response to exactly this
request in this slot window. It does not prove which weights ran, nor that the answer is true.
