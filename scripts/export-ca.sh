#!/bin/zsh
# Export the local TLS-inspection root CA for the container.
#
# Corporate TLS inspection (Netskope/Goskope here, but any local root works the
# same way) re-signs HTTPS with a private root. macOS trusts that root from the
# System keychain, so the host's requests succeed, while a container only ships
# the public Mozilla roots and fails every intercepted host with
# SELF_SIGNED_CERT_IN_CHAIN ("fetch failed" from Node).
#
# This writes the inspection roots to state/ca.pem, which compose.yaml mounts
# into the digest container at /app/state/ca.pem and Node reads through
# NODE_EXTRA_CA_CERTS. Absent file is harmless: Node ignores the variable.
set -euo pipefail

REPO_DIR="${0:A:h:h}"
OUT="$REPO_DIR/state/ca.pem"

[[ "$(uname -s)" == "Darwin" ]] || exit 0

tmp="$(mktemp)"
trap 'rm -f "$tmp"' EXIT

for pattern in goskope netskope; do
  for keychain in /Library/Keychains/System.keychain \
    /System/Library/Keychains/SystemRootCertificates.keychain; do
    security find-certificate -a -c "$pattern" -p "$keychain" 2>/dev/null || true
  done
done > "$tmp"

mkdir -p "${OUT:h}"
awk '
  /-----BEGIN CERTIFICATE-----/ { block = ""; inblock = 1 }
  inblock { block = block $0 "\n" }
  /-----END CERTIFICATE-----/ {
    if (inblock && !seen[block]++) printf "%s", block
    inblock = 0
  }
' "$tmp" > "$OUT.candidate"

if [[ -s "$OUT.candidate" ]]; then
  mv "$OUT.candidate" "$OUT"
else
  rm -f "$OUT.candidate"
fi
