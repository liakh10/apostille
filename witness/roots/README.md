# Witness trust roots

- **Intel (TDX):** the Intel SGX Root CA is pinned inside `@phala/dcap-qvl@0.6.6` (`constants.TRUSTED_ROOT_CA_DER`); the package
  version is exact in `package.json`, so the root changes only with a reviewed upgrade.
- **AMD (SEV-SNP):** `amd.json` lists SHA-256 pins of the ARK certificates. It ships empty: no SNP notary exists before launch.
  When an SNP host is chosen, fetch `https://kdsintf.amd.com/vcek/v1/<Milan|Genoa>/cert_chain`, take the self-signed ARK, compute
  `sha256` of its DER on two machines, and add the hex here. Until then an SNP quote fails with `ARK_PIN`.
