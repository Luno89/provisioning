#!/usr/bin/env bash
set -euo pipefail

REPO_DIR="${REPO_DIR:-/opt/nowrinkles}"
SERVICE="${SERVICE:-nowrinkles}"
ROOT_API="${ROOT_API:-http://127.0.0.1:3001}"
ROOT_SETTINGS="${REPO_DIR}/apps/backend/.env"
ROOT_READY_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
ROOT_READY_TSX="${ROOT_READY_DIR}/../../node_modules/.bin/tsx"

serves_readiness() {
  git -C "$REPO_DIR" cat-file -e "HEAD:apps/backend/src/platform/routes/readiness.ts" 2>/dev/null
}

restarts_of_service() {
  systemctl show -p NRestarts --value "$SERVICE"
}

service_gave_up() {
  ! systemctl is-active --quiet "$SERVICE" || [ "$(restarts_of_service)" != "$1" ]
}

readiness_token() {
  grep -E '^METRICS_TOKEN=' "$ROOT_SETTINGS" 2>/dev/null | tail -n1 | cut -d= -f2- || true
}

readiness_said() {
  printf 'header = "Authorization: Bearer %s"\n' "$1" | curl -s -K - --connect-timeout 5 -w '\n%{http_code}' "${ROOT_API}/api/ready/detail" || true
}

verdict_of() {
  if [ "$1" = "000" ] || [ -z "$1" ]; then echo "waiting nothing answers yet"; return 0; fi
  printf '%s' "$2" | "$ROOT_READY_TSX" "$ROOT_READY_DIR/ready-verdict.ts" "$1"
}

wait_for_root_ready() {
  local restarts token said code verdict waited=0
  token="$(readiness_token)"
  if [ -z "$token" ]; then
    echo "  METRICS_TOKEN is not in root's settings (${ROOT_SETTINGS}), so what root waits on cannot be read; root-settings.sh writes it"
    return 1
  fi
  restarts="$(restarts_of_service)"
  while :; do
    said="$(readiness_said "$token")"
    code="${said##*$'\n'}"
    verdict="$(verdict_of "$code" "${said%$'\n'*}")"
    case "$verdict" in
      ready) return 0 ;;
      hopeless*) echo "  root will never be ready: ${verdict#hopeless }"; return 1 ;;
    esac
    if service_gave_up "$restarts"; then
      echo "  root restarted or stopped before it said it is ready (${verdict#waiting })"
      return 1
    fi
    waited=$((waited + 2))
    [ $((waited % 30)) -eq 0 ] && echo "  still waiting for root to say it is ready (${waited}s): ${verdict#waiting }"
    sleep 2
  done
}

wait_for_release_without_readiness() {
  local restarts code waited=0
  echo "  this release predates /api/ready, so only its answering is waited on"
  restarts="$(restarts_of_service)"
  while :; do
    code="$(curl -s -o /dev/null -w '%{http_code}' -m 5 "${ROOT_API}/api/clusters" || echo 000)"
    [ "$code" != "000" ] && return 0
    service_gave_up "$restarts" && return 1
    waited=$((waited + 2))
    [ $((waited % 30)) -eq 0 ] && echo "  still waiting for the backend (${waited}s)"
    sleep 2
  done
}

wait_for_root() {
  if serves_readiness; then wait_for_root_ready; else wait_for_release_without_readiness; fi
}

if [ "${1:-}" = wait ]; then wait_for_root; fi
