#!/usr/bin/env bash
set -euo pipefail

authority="${1:?lab-trust.sh takes the certificate of the authority Caddy made}"
anchor=/etc/pki/ca-trust/source/anchors/koala-lab.crt

if ! openssl x509 -in "$authority" -noout 2>/dev/null; then
  echo "${authority} is not a certificate, so this lab host's trust was left as it was" >&2
  exit 1
fi
install -m 644 -o root -g root "$authority" "$anchor"
restorecon "$anchor"
update-ca-trust extract
