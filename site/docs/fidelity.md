---
title: Fidelity Fund and faults
order: 3
description: How a false apostille is proven on chain, what the notary forfeits, who gets paid, and what witnesses stake.
---
# Fidelity Fund and faults

Twenty percent of every fee goes into the Fidelity Fund. It pays only one thing: a bounty to whoever proves, to the program itself, that a notary signed something the log contradicts. Its balance is on the home page: SOL nobody has been able to claim.

## The three faults

- **Omission.** The notary promised leaf L at a batch and index, but the root on chain holds a different leaf there, or the batch is smaller than the index.
- **Lateness.** The promised batch is not on chain inside the merge window (600 slots at launch) after the promise's issue slot. A promise dated in the future is a fault by itself.
- **Equivocation.** Two signed heads for one batch with a different size or root, or a signed head that contradicts the batch on chain.

Each proof is checked entirely in the program, with the Ed25519 precompile and SHA-256. Proofs work for old batches too: a batch that has left the notary's ring is proven through its epoch.

## What a proven fault does

- **The notary is faulted.** It posts no more batches. Every batch from the fault's sequence number on is void: `verify` refuses it for every program. A fault proven later for an earlier batch moves that line back, never forward.
- **The notary forfeits.** Its bond (built from its operating income up to 2 SOL) and the income it has not drawn move into the Fidelity Fund.
- **The prover is paid** from the Fund: the smallest of 10 SOL, 10% of the Fund before the proof, and what the notary forfeited.

Because the forfeit goes in before the bounty comes out, the Fund never shrinks on a fault, and an operator cannot drain it by faulting its own notaries: a notary with nothing to forfeit yields no bounty. That is also the honest limit: proving a fault of a brand-new notary voids its batches but pays little or nothing.

## Witnesses

A witness downloads every batch, recomputes the root, checks each receipt and promise and, for a Grade A notary, its attestation, then co-signs on chain. To co-sign it must show the full receipt at a sample index with its Merkle path. The index comes from a slot hash taken after the batch was posted, the root and the witness's own key, so nobody knows it when the batch is posted and each witness gets its own.

| | Launch setting |
|---|---|
| Witness bond | 0.1 SOL, returned 216,000 slots after the witness asks to leave |
| Owner | a wallet; it receives the earnings and the bond |
| Cosign window | from 2 slots after the batch is posted until 450 slots after it |
| Witnessed | three cosigns; a batch with fewer is shown as unwitnessed, and `verify` returns the count so programs choose |
| Pay | the first seven cosigners of a batch split its witness budget: 15% of the fees that notary settled since its previous batch |

**Vouching for Grade A.** A notary becomes Grade A only after a notice delay of 9,000 slots, with an active registered measurement and enough vouches from witnesses that checked its attestation: at least two vouches that together weigh 0.2 SOL. A vouch weighs the witness's bond, capped at 1 SOL, and counts only from a witness bonded with at least 0.1 SOL that is 432,000 slots old or a genesis witness, and that registered before the notary was proposed. A vouch counts as given: a witness that leaves later still counts in the quorum it helped reach.

A cosign proves the witness had the data, not that it ran every check. A batch posted with nothing settled pays witnesses nothing, and such batches are rate-limited by the program (one per half of the notary's merge window at most) so they cannot be used to make witnesses pay fees for empty work. A full batch is never held back: it posts at once. Until independent witnesses run, batches are witnessed by our own witnesses, and the [Witnesses](/witnesses) page lists every key and its owner.
