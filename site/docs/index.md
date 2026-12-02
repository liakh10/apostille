---
title: Trust points
order: 1
description: What an Apostille receipt proves, what it does not, and whom you trust for each part. Then the threat model.
---
# What you trust when you trust a receipt

An apostille is a receipt for one AI call: which provider answered, under which exact model name, salted hashes of what was asked and what came back, the provider's request id, its TLS key, and the slot window. Six points decide how far it can be trusted. They come first, before anything else on this site.

1. **Sealed hardware.** A Grade A receipt is signed by a key that was generated inside a confidential VM (Intel TDX or AMD SEV-SNP) whose measurement matches a build anyone can reproduce from the public repository, and the key never leaves it. You trust Intel's or AMD's attestation roots and the absence of a working side-channel attack on that platform. Grade B receipts are signed by our server key: they prove only that our server saw the exchange. Every page says which grade, and the grade shown is the notary's registration on chain, never what a receipt claims about itself.
2. **What a receipt proves, and what it does not.** It proves that the provider's API endpoint, reached over pinned TLS with its certificate key recorded, returned exactly this response to exactly this request for this model string inside this slot window. It does not prove which weights the provider actually ran: a provider can serve a different model under a name. Proof of model for open-weight providers is a later phase.
3. **Privacy.** Prompts and responses pass through the gateway in plaintext, because it has to call the provider. The measured code keeps nothing but the receipt. Each call gets its own salt, which only the caller receives, so short prompts cannot be guessed from the log. Publishing the text to the Register is opt-in per call. Your provider key is used for one upstream request and dropped.
4. **The meter.** Fees are counted by the measured gateway code and itemised in the log: every leaf carries its tab. Caps per tab and per day bound any metering error, and a tab owner can close at any time after a notice window.
5. **The admin.** The admin can pause new tabs, change fees inside hard caps, propose notaries and measurements (each only after a public notice delay, with witnesses vouching), retire them, and withdraw the treasury. Through the program it cannot move a tab's deposit beyond settled fees or witness earnings, and the Fidelity Fund pays every proven fault while the program runs. While the program is upgradeable, the upgrade authority can replace it; the plan is to freeze it once stable or put it under a timelocked multisig.
6. **Liveness.** If every notary is down, calls fail closed: the client gets the provider's error or ours, never an unsealed answer labelled sealed. A caller can choose unsealed answers explicitly with the `Apostille-Passthrough` header; those calls carry no receipt.

## How a receipt becomes checkable

The gateway signs a **promise** the moment it answers: the batch and the leaf index where the receipt will sit. Within a few hundred slots the notary posts the batch's Merkle root on Solana. **Witnesses** download the batch, recompute the root, check every promise and co-sign on chain. From then on anyone checks the receipt on its page, offline with the SDK or CLI, inside Claude through the MCP server, or inside any Solana program by CPI. The byte layout is on [The receipt, byte by byte](receipt.md).

If a notary ever signs something the log contradicts, anyone can prove it to the program and is paid from the **Fidelity Fund**: see [Fidelity Fund and faults](fidelity.md).

## Threat model {#threat-model}

| Threat | Impact | Mitigation |
|---|---|---|
| The notary key leaves the enclave (TEE break, side channel, bug) | forged receipts | Grade A only for registered measurements; a fresh key per boot; several notaries; provable faults on chain; later a quorum across TDX and SEV-SNP; prompt rotation |
| The operator runs unmeasured code (Grade B) | forged receipts | labelled Grade B everywhere; the CPI returns the registered grade; programs can require A |
| A notary omits or reorders a promised leaf | denial of a call that happened | the index is fixed in the promise; omission, lateness and equivocation are provable on chain and paid from the Fidelity Fund |
| Log data withheld | a batch nobody can check | witnesses need the data to co-sign (sample proof derived from the root); unwitnessed batches are marked |
| A provider serves another model under a name | a true receipt of a misleading answer | stated scope (point 2); the reported model is recorded beside the requested one; the census shows both |
| A caller swaps a receipt between contexts | misattribution | the receipt binds both commits; the caller reveals the salt and texts to prove content |
| Dictionary attack on short prompts | privacy leak | a per-call salt held only by the caller |
| Provider key exfiltration | the caller's key stolen | never persisted; an egress allow-list; measured code; no header logs |
| Meter overbilling | a tab drained | daily cap, a per-settle cap, itemised leaves per tab, close with a notice window |
| Self-dealing calls | inflated counters | every paid call costs a real fee and a provider bill; the paid and free counts are shown apart |
| Witness free-riding or one owner running many witnesses | weak witnessing | sample proofs; public vouches; until independent witnesses run, batches are witnessed by our own witnesses and this page says so |
| Spam on the gateway | an outage | per-tab rate limits, a cached public API, notary capacity planned ahead |
| Abuse in published text | harmful content shown | publishing is opt-in, filtered, and a takedown keeps only the hash |
| Admin key or upgrade authority | the program swapped | point 5; notice delays on notaries and measurements; the freeze plan |
| Slot or clock manipulation | a wrong time window | the after slot is a real blockhash from two RPC sources; the before slot is the batch's own slot on chain |

Every finding from the audit and the fuzzing runs is listed with its id, severity, fix owner and proving test on [Reports](/reports). Disclosures: `SECURITY.md` in the repository.
