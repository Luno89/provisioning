#!/usr/bin/env bash

main() {
  set -euo pipefail
  export NODE_OPTIONS="--max-old-space-size=4096"
  npm run build --silent
  npm run typecheck --silent
  npm run lint --silent
}

if [[ "${BASH_SOURCE[0]}" == "$0" ]]; then main "$@"; fi
