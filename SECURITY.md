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

## Known issues (audit round 6, against program f80f968, gateway 74f80cc, SDK 48d952b, examples b4e11b5)
Open Critical: 0. Open High: 0. Open Medium: 0. Every High finding (AP-01, 02, 04, 05, 08, 11, 14, 15, 24) is verified fixed; chain proofs
run on a quick build of the committed program (`audit/chain/`, 15 tests, green twice), SDK and gateway proofs in `audit/test/`
(19 tests, green twice), plus the gateway's own heap/log/data key-leak test (green twice).

| id | severity | issue | status |
|---|---|---|---|
| AP-34 | Low | the example bounty pays any sealed answer to its question; the answer's content is not checked | open |
| AP-13 | Low | one holder balance can rotate across wallets for the exemption (free calls only, counted apart) | accepted |

Stated limits (not findings): a quorum of witnesses is as strong as the bond capital behind it, and witness owners are not
identified; at launch every quorum includes a genesis witness of ours. Cosign sampling stops a notary from pre-building a batch whose
samples it knows; it cannot stop a witness that colludes with the notary from cosigning with only its sample. The response commit
covers the assembled answer (error and incomplete included), not the raw stream bytes (CONTRACT §4). The key-leak test reads the V8
heap, logs and data files; off-heap socket buffers and the enclave's memory are covered by the measured build, not by that test.
