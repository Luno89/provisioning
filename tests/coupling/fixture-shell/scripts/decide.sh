#!/usr/bin/env bash
LIMIT="${LIMIT:-3}"
refused_over() {
  if [ "$1" -gt "$LIMIT" ]; then
    echo "refused: $1 is over ${LIMIT}"
    return 1
  fi
  curl -sS -d "$1" "$ROOT_URL/api/counts"
}
never_run() {
  curl -sS "$ROOT_URL/api/never"
}
main() {
  set -euo pipefail
  refused_over "$@"
}
if [[ "${BASH_SOURCE[0]}" == "$0" ]]; then main "$@"; fi
