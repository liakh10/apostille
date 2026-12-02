---
title: Fidelity Fund and faults
order: 3
description: How a false apostille is proven on chain and who gets paid.
---
# Fidelity Fund and faults

Twenty percent of every fee goes into the Fidelity Fund. It pays only one thing: a bounty to whoever proves, to the program itself, that a notary signed something the log contradicts. Its balance is on the home page: SOL nobody has been able to claim.

## The three faults

- **Omission.** The notary promised leaf L at a batch and index, but the root on chain holds a different leaf there, or the batch is smaller than the index.
- **Lateness.** The promised batch is not on chain within the merge window after the promise.
- **Equivocation.** Two signed heads for one batch with different roots, or a signed head that contradicts the root on chain.

Each proof is checked entirely in the program, with the Ed25519 precompile and SHA-256. A proven fault marks the notary faulted (no more batches), voids the batches it affects for every CPI consumer, and pays the prover.

## Witnesses

A witness downloads every batch, recomputes the root, checks each promise and the notary's attestation once, then co-signs on chain with a sample leaf whose index is derived from the root, which proves it held the data. A batch with fewer than three cosigns inside the window is shown as unwitnessed. The first seven valid cosigners share the witness pool's part of that batch's fees.

A cosign proves the witness had the data, not that it ran every check. Until independent witnesses run, batches are witnessed by our own witnesses, and the [Witnesses](/witnesses) page lists every key and its owner.
