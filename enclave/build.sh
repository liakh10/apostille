#!/bin/zsh
# Build the notary image twice in two empty directories and require the same digests (SPEC §6 "Reproducible build").
# Prints the image digest, the compose hash and the measurement for propose_measurement. --lock rewrites build.lock.json.
set -e
cd "${0:A:h}"
a=$(mktemp -d) b=$(mktemp -d)
node build.mjs --out "$a" >/dev/null
node build.mjs --out "$b" >/dev/null
for f in build.json app-compose.json docker-compose.yml oci/index.json; do cmp -s "$a/$f" "$b/$f" || { echo "NOT reproducible: $f differs"; exit 1; }; done
diff -r "$a/oci" "$b/oci" >/dev/null || { echo "NOT reproducible: OCI blobs differ"; exit 1; }
python3 - "$a/build.json" <<'PY'
import json, sys
s = json.load(open(sys.argv[1]))
print("reproducible: two builds, same bytes")
for k in ("image", "image_digest", "app_layer_digest", "compose_hash", "measurement", "measurement_provisional"):
    print(f"{k:24} {s[k]}")
PY
rm -rf "$a" "$b"
[[ "$1" == "--lock" ]] && node build.mjs --lock >/dev/null && echo "build.lock.json written"
node build.mjs --check
