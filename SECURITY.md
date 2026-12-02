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

## Known issues (round 0, against the specification draft)
| id | severity | issue | status |
|---|---|---|---|
| AP-01 | High | promise does not bind the program id (cross-deployment fault evidence) | open |
| AP-02 | High | `prove_late` deadline counts from the pre-call slot; long calls fault an honest notary | open |
| AP-04 | High | grade is self-asserted in receipt flags | open |
| AP-05 | High | a substituted leaf keeps verifying after its fault is proven | open |
| AP-08 | High | two different upstream requests can share one request commit | open |
| AP-11 | High | any active notary can settle any tab up to its daily cap | open |
| AP-14 | High | the operator can claim the Fidelity Fund by faulting its own notary | open |
| AP-15 | High | free witness registration lets one owner meet quorum and vouch notaries | open |

Medium and Low items (AP-03, AP-06, AP-07, AP-09, AP-10, AP-12, AP-13, AP-16, AP-17, AP-18, AP-19, AP-20, AP-21) are in
`audit/findings.json`.
