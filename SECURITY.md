# Security

Apostille is pre-launch. Nothing is deployed on mainnet. This file is the disclosure policy, the list of known issues and where the
internal audit lives.

## Reporting a problem
Open a private report through GitHub security advisories on this repository (the repository will be public at launch). Please include
a receipt id, batch seq or transaction signature when the issue is on chain. Do not post a working exploit for an unfixed issue in
public. Faults the program can prove on its own (`prove_omission`, `prove_late`, `prove_equivocation`) need no report: submit the proof
and the program pays the bounty.

## What we treat as security issues
- A receipt that verifies (offline, on the receipt page, through MCP or by CPI `verify`) for an exchange that did not happen as stated.
- A grade shown higher than the notary's registered grade.
- Any path that moves a tab deposit, the Fidelity Fund or witness earnings other than the documented ones.
- A provider API key or a salt leaving the gateway (logs, errors, redirects, the log store, receipt pages).
- Two different upstream requests, or two different responses, that share one commit.
- An honest notary that can be faulted by anyone.

Out of scope by design (stated in the trust points): which weights a provider actually ran under a model name; the upgrade authority
while the program is upgradeable; Grade B receipts, which prove only that our server saw the exchange.

## Internal audit
- Threat model: `audit/THREAT-MODEL.md` (from SPEC §10, expanded per component, with the checks each round runs).
- Findings: `audit/findings.json` (`AP-NN`, severity, fix owner, status, history). Fuzz findings use `FZ-NN` in `fuzz/`.
- Proof tests: `audit/test/` (`cd audit && npm test`). Every finding has a test that fails while the finding is open and passes once
  the fix lands; `todo` tests wait for the part they need.
- Launch gate: zero open Critical or High findings, every fixed finding's proof test green twice.

## Known issues (audit round 4, against program 8774b38, gateway a96396e, SDK 1a85d2f, witness ae8d838)
Every High finding of rounds 0 to 3 is verified fixed: AP-01, AP-02, AP-04, AP-05, AP-08, AP-11, AP-14, AP-15, AP-24 (proof tests in
`audit/test/` and on the audit chain in `audit/chain/`, each green twice). Chain proofs ran on the program's quick build with one
line patched for AP-30 below; they are re-run on the program's own build once AP-30 lands.

| id | severity | issue | status |
|---|---|---|---|
| AP-30 | Medium | `init_config` fails on both builds (launch `epoch_batches` above the ring's cap): launch blocker | open |
| AP-26 | Medium | one owner's witnesses can take the witness pool by cosigning back-to-back full batches | open |
| AP-31 | Medium | the example bounty consumer pays any claimer (front-runnable) | open |
| AP-16 | Medium | the cosign sample is known before the batch lands | open |
| AP-10 | Low | the response commit covers the assembled answer, not the raw stream bytes | open |
| AP-13 | Low | one holder balance can rotate across wallets for the exemption | open |
| AP-28 | Low | passthrough needs no tab (unauthenticated relay) | open |
| AP-29 | Low | streams are labelled sealed before the seal | open |

Stated limits (not findings): a quorum of witnesses is as strong as the bond capital behind it, and witness owners are not
identified; at launch every quorum includes a genesis witness of ours.
