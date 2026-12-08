#!/usr/bin/env bash
set -euo pipefail

REPO_DIR="${REPO_DIR:-/opt/nowrinkles}"
SERVICE="${SERVICE:-nowrinkles}"
ROOT_API="${ROOT_API:-http://127.0.0.1:3001}"

serves_readiness() {
  git -C "$REPO_DIR" cat-file -e "HEAD:apps/backend/src/platform/routes/readiness.ts" 2>/dev/null
}

restarts_of_service() {
  systemctl show -p NRestarts --value "$SERVICE"
}

service_gave_up() {
  ! systemctl is-active --quiet "$SERVICE" || [ "$(restarts_of_service)" != "$1" ]
}

wait_for_root_ready() {
  local restarts code waited=0
  restarts="$(restarts_of_service)"
  while :; do
    code="$(curl -s -o /dev/null -w '%{http_code}' --connect-timeout 5 "${ROOT_API}/api/ready" || true)"
    [ "$code" = "200" ] && return 0
    if service_gave_up "$restarts"; then
      echo "  root restarted or stopped before it said it is ready (it last answered ${code:-nothing})"
      return 1
    fi
    waited=$((waited + 2))
    [ $((waited % 30)) -eq 0 ] && echo "  still waiting for root to say it is ready (${waited}s; it answers ${code:-nothing}, and its operator sees why at /api/ready/detail)"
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
