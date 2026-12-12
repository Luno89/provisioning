#!/usr/bin/env bash

LAB_ANCHOR=/etc/pki/ca-trust/source/anchors/koala-lab.crt

trust_authority() {
  local authority="$1"
  if ! openssl x509 -in "$authority" -noout 2>/dev/null; then
    echo "${authority} is not a certificate, so this lab host's trust was left as it was" >&2
    return 1
  fi
  install -m 644 -o root -g root "$authority" "$LAB_ANCHOR"
  restorecon "$LAB_ANCHOR"
  update-ca-trust extract
}

main() {
  set -euo pipefail
  trust_authority "${1:?lab-trust.sh takes the certificate of the authority Caddy made}"
}

if [[ "${BASH_SOURCE[0]}" == "$0" ]]; then main "$@"; fi
