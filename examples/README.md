# Open CPI examples

Three Solana programs that require a sealed model answer before they act. Each one CPIs `apostille::verify`, checks that the return
data came from the Apostille program (Anchor's `Return::get` does not), and takes grade, witness count and faulted flag from the return
data, never from the receipt it was handed.

| example | where | what it does |
|---|---|---|
| bounty | `program/programs/consumer` (program part) | escrow paid once to whoever brings a sealed answer from the required model (optionally to a fixed question) |
| agent treasury | `examples/programs/treasury` | an agent spends only when the named model, asked the exact request fixed in the proposal (`request_commit`, required), wrote `APPROVE <spend_id> <recipient> <lamports>` after the spend was filed; the response is staged on chain and checked against `response_commit` |
| question resolver | `examples/programs/resolver` | a fixed request (known `request_commit`, caller-chosen salt) answered after `open_slot`; the earliest sealed answer wins, challenge window, then final |

Build: `anchor build` here (depends on `../program/programs/apostille` with the `cpi` feature). Unit tests: `cargo test`.
On chain: `zsh test/chain.sh start && node test/e2e.mjs; zsh test/chain.sh stop` (devx ports 46899…, the program's quick build, a
Grade B lab notary from the verifier part's DrillKit, batches posted by its batcher). 22 steps: the treasury pays once on the sealed
approval and refuses a 10x amount, an answer to another request, a decision sealed before the proposal, another model, the wrong recipient, a response that does not
match the commit, and a replay; the resolver records a later YES, refuses another request, an ambiguous answer and one sealed before the
question opened, lets an earlier NO replace it, refuses a later one, finalizes only after the challenge window. Program ids
are localnet ids from `target/deploy/*-keypair.json`; a real deployment makes its own.

What a sealed answer proves: the named model, through a provider's API endpoint, returned exactly this response to exactly this
request in this slot window. It does not prove which weights ran, nor that the answer is true.
