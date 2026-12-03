# Deploying the gateway: notes for whoever runs the front

- **Never log request paths or query strings** in front of the gateway (CDN, load balancer, dstack-gateway access logs, reverse proxy):
  `/t/<tab-token>/…` carries a bearer tab token in the path (audit AP-17), and Google clients may put `?key=<provider key>` in the
  query. Log method, host, status and timing only. The gateway itself never logs paths, headers or bodies (`test/keyleak.test.mjs`,
  and the AP-17 test in `test/e2e.test.mjs`).
- Do not terminate TLS outside an attested environment: either dstack-gateway (its own TDX CVM) or TLS inside the notary CVM
  (`APOSTILLE_TLS_CERT_FILE` / `APOSTILLE_TLS_KEY_FILE`). A plain cloud load balancer in front would see prompts and provider keys.
- No request or response bodies in any APM, tracing or error reporter; no core dumps from the notary host.
- `APOSTILLE_OPEN=1`, `APOSTILLE_LAB=1`, upstream overrides and the budget guard are lab-only; Grade A refuses overrides.
- Unsealed traffic (helper routes, `Apostille-Passthrough: 1`) still needs a tab or an x402 payment (AP-28): the gateway is not a relay.
- The clock needs two independent RPC providers (`APOSTILLE_RPCS`); with one, calls fail closed (503) by design.
- Watch `/healthz`: `chain.status` must be `active` (anything else and the gateway answers 503 `notary_inactive` by design), `chain.posting_lag_slots` should stay near `batch_slots` (150); at 300 unpaid traffic is refused and at 450 everything is (the batcher is down or behind), `alerts` and `halted` report log write trouble.
