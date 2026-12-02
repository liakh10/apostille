# Apostille notary image (Grade A)

`./build.sh` builds the notary image twice from scratch and requires identical bytes, then prints what `propose_measurement` registers:

- **image** `ghcr.io/liakh10/apostille-notary@sha256:…`: base `node:20.20.2-bookworm-slim` linux/amd64 pinned by digest (its manifest and
  config are committed in `base/` and checked against their digests) plus one uncompressed app layer = `gateway/{package.json,bin,src}`
  (sorted, uid 0, fixed modes, mtime = SOURCE_DATE_EPOCH). No Docker needed; `out/oci/` is an OCI layout with our blobs.
- **compose_hash** = sha256(`app-compose.json`), the dstack app definition that pins the image by digest and every setting except
  `APOSTILLE_RPCS` (allowed env). It appears in RTMR3's `compose-hash` event.
- **measurement** = sha256("APOSTILLE-MEASURE-1" ‖ 0x01 ‖ MRTD ‖ RTMR0 ‖ RTMR1 ‖ RTMR2 ‖ compose_hash) (CONTRACT §5).
  `measurement_provisional: true` until `dstack-os.json` holds the recorded MRTD/RTMR0-2 of the dstack OS image and VM shape.

`node build.mjs --check` (CI) fails unless a rebuild equals `build.lock.json`; any gateway change changes the digest, so re-lock with
`./build.sh --lock` in the same commit.

## Launch steps (owner/lead)
1. Phala Cloud (dstack TDX) account; choose the VM shape; record MRTD/RTMR0-2 for that OS version (`dstack-mr`, or the first quote) into
   `dstack-os.json`, set `verified: true`, `./build.sh --lock`.
2. Push: `crane`/`skopeo copy oci:out/oci docker://ghcr.io/liakh10/apostille-notary@<digest>` (base blobs come from Docker Hub).
3. Deploy `out/app-compose.json` with `APOSTILLE_RPCS` (two providers) as the only encrypted env; public logs and TCB info stay on.
4. `propose_measurement(measurement)` one `measurement_delay` ahead (public notice), then `propose_notary` with the boot's notary key and
   `quote_hash = sha256(quote.bin)` from `GET /notary`.
TLS: dstack-gateway terminates TLS inside its own attested CVM by default; for TLS inside the notary CVM provide
`APOSTILLE_TLS_CERT_FILE` / `APOSTILLE_TLS_KEY_FILE` (in-CVM ACME, e.g. dstack-ingress); an owner decision with the domain.
