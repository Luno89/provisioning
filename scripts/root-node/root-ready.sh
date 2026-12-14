#!/usr/bin/env bash

REPO_DIR="${REPO_DIR:-/opt/nowrinkles}"
SERVICE="${SERVICE:-nowrinkles}"
WORKERS="${SERVICE}-workers"
ROOT_API="${ROOT_API:-http://127.0.0.1:3001}"
ROOT_SETTINGS="${REPO_DIR}/apps/backend/.env"
ROOT_READY_VERDICT="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)/ready-verdict.ts"
ROOT_SERVICES_ENDED="apps/backend/src/scripts/root-services-ended.ts"

serves_readiness() {
  git -C "$REPO_DIR" cat-file -e "HEAD:apps/backend/src/platform/routes/readiness.ts" 2>/dev/null
}

reads_services_ended() {
  git -C "$REPO_DIR" cat-file -e "HEAD:${ROOT_SERVICES_ENDED}" 2>/dev/null
}

services_said() {
  (cd "$REPO_DIR" && "${REPO_DIR}/node_modules/.bin/tsx" "${REPO_DIR}/${ROOT_SERVICES_ENDED}" "$@")
}

root_said() {
  echo "  what ${SERVICE} last said:"
  journalctl -u "$SERVICE" -n 20 --no-pager -o cat 2>&1 | sed 's/^/    /' || true
}

restarts_of() {
  systemctl show -p NRestarts --value "$1"
}

gave_up() {
  ! systemctl is-active --quiet "$1" || [ "$(restarts_of "$1")" != "$2" ]
}

root_setting() {
  grep -E "^$1=" "$ROOT_SETTINGS" 2>/dev/null | tail -n1 | cut -d= -f2- || true
}

readiness_said() {
  printf 'header = "Authorization: Bearer %s"\n' "$1" | curl -s -K - --connect-timeout 5 -w '\n%{http_code}' "${ROOT_API}/api/ready/detail" || true
}

verdict_of() {
  if [ "$1" = "000" ] || [ -z "$1" ]; then echo "waiting nothing answers yet"; return 0; fi
  printf '%s' "$2" | "${REPO_DIR}/node_modules/.bin/tsx" "$ROOT_READY_VERDICT" "$REPO_DIR" "$1"
}

wait_for_root_ready() {
  local restarts token said code verdict services="" ended waited=0
  token="$(root_setting METRICS_TOKEN)"
  if [ -z "$token" ]; then
    echo "  METRICS_TOKEN is not in root's settings (${ROOT_SETTINGS}), so what root waits on cannot be read; root-settings.sh writes it"
    return 1
  fi
  restarts="$(restarts_of "$SERVICE")" || { echo "  systemd does not say how often ${SERVICE} restarted, so a restart could not end the wait"; return 1; }
  if reads_services_ended; then
    services="$(services_said restarts)" || { echo "  how often root's services restarted could not be read: ${REPO_DIR}/${ROOT_SERVICES_ENDED} did not run with ${REPO_DIR}'s tsx"; return 1; }
  else
    echo "  this release predates reading whether root's services ended, so only ${SERVICE} stopping or restarting ends the wait"
  fi
  while :; do
    said="$(readiness_said "$token")"
    code="${said##*$'\n'}"
    verdict="$(verdict_of "$code" "${said%$'\n'*}")" || { echo "  root's answer (${code}) could not be judged: ${ROOT_READY_VERDICT} did not run with ${REPO_DIR}'s tsx and readiness"; return 1; }
    case "$verdict" in
      ready) return 0 ;;
      hopeless*) echo "  root will never be ready: ${verdict#hopeless }"; return 1 ;;
      waiting*) ;;
      *) echo "  root's answer (${code}) could not be judged: ${ROOT_READY_VERDICT} said '${verdict}'"; return 1 ;;
    esac
    if [ -n "$services" ]; then
      ended="$(services_said since "$services")" || { echo "  whether root's services ended could not be read: ${REPO_DIR}/${ROOT_SERVICES_ENDED} did not run with ${REPO_DIR}'s tsx"; return 1; }
      if [ -n "$ended" ]; then
        echo "  root will never be ready: ${ended}"
        root_said
        return 1
      fi
    fi
    if gave_up "$SERVICE" "$restarts"; then
      echo "  root restarted or stopped before it said it is ready (${verdict#waiting })"
      root_said
      return 1
    fi
    waited=$((waited + 2))
    if [ $((waited % 30)) -eq 0 ]; then echo "  still waiting for root to say it is ready (${waited}s): ${verdict#waiting }"; fi
    sleep 2
  done
}

wait_for_release_without_readiness() {
  local restarts code waited=0
  echo "  this release predates /api/ready, so only its answering is waited on"
  restarts="$(restarts_of "$SERVICE")" || { echo "  systemd does not say how often ${SERVICE} restarted, so a restart could not end the wait"; return 1; }
  while :; do
    code="$(curl -s -o /dev/null -w '%{http_code}' -m 5 "${ROOT_API}/api/clusters" || echo 000)"
    [ "$code" != "000" ] && return 0
    if gave_up "$SERVICE" "$restarts"; then echo "  root restarted or stopped before it answered"; return 1; fi
    waited=$((waited + 2))
    if [ $((waited % 30)) -eq 0 ]; then echo "  still waiting for the backend (${waited}s)"; fi
    sleep 2
  done
}

wait_for_root() {
  git -C "$REPO_DIR" rev-parse -q --verify HEAD >/dev/null || { echo "  ${REPO_DIR} has no commit checked out, so which wait applies cannot be told"; return 1; }
  if serves_readiness; then wait_for_root_ready; else wait_for_release_without_readiness; fi
}

wait_for_host_worker() {
  local port restarts code waited=0
  port="$(root_setting HEALTH_PORT)"
  case "$port" in
    ''|0) echo "  HEALTH_PORT in root's settings is ${port:-missing}, so whether the host worker runs cannot be read; root-settings.sh sets it"; return 1 ;;
  esac
  restarts="$(restarts_of "$WORKERS")" || { echo "  systemd does not say how often ${WORKERS} restarted, so a restart could not end the wait"; return 1; }
  while :; do
    code="$(curl -s -o /dev/null -w '%{http_code}' --connect-timeout 5 "http://127.0.0.1:${port}/healthz" || true)"
    case "$code" in
      200) return 0 ;;
      000|''|503) ;;
      *) echo "  something other than the host worker answers on 127.0.0.1:${port} (${code})"; return 1 ;;
    esac
    if gave_up "$WORKERS" "$restarts"; then
      echo "  the host worker (${WORKERS}) restarted or stopped before it said it runs: journalctl -u ${WORKERS} says why"
      return 1
    fi
    waited=$((waited + 2))
    if [ $((waited % 30)) -eq 0 ]; then echo "  still waiting for the host worker to say it runs (${waited}s; it answers ${code:-nothing})"; fi
    sleep 2
  done
}

wait_for_root_running() {
  wait_for_root && wait_for_host_worker
}

main() {
  set -euo pipefail
  if [ "${1:-}" = wait ]; then wait_for_root_running; fi
}

if [[ "${BASH_SOURCE[0]}" == "$0" ]]; then main "$@"; fi
