#!/usr/bin/env bash

UP=""
SEEN=""

finish() {
  [ -z "$UP" ] || { kill "$UP" 2>/dev/null; wait "$UP" 2>/dev/null; } || true
  rm -f "$OUT"
}

refused_for_good() {
  case "$1" in
    *x509:*|*tls:*|*certificate*) return 0 ;;
  esac
  return 1
}

said_once() {
  case "$SEEN" in
    *"|$1|"*) ;;
    *) SEEN="${SEEN}|$1|"; echo "Tailscale is still trying ${SERVER}: $1" >&2 ;;
  esac
}

tailscale_errors() {
  journalctl -u tailscaled --since "$SINCE" -o cat --no-pager 2>/dev/null | grep 'Received error: ' || true
}

on_mesh() {
  tailscale ip -4 >/dev/null 2>&1
}

wait_on_mesh() {
  local said error
  until on_mesh; do
    if [ -n "$UP" ] && ! kill -0 "$UP" 2>/dev/null; then
      if wait "$UP"; then UP=""; continue; fi
      UP=""
      echo "tailscale up failed: $(tail -n1 "$OUT")" >&2
      exit 1
    fi
    while IFS= read -r said; do
      error="${said#*Received error: }"
      if refused_for_good "$error"; then
        echo "Tailscale cannot join ${SERVER}: ${error}" >&2
        exit 1
      fi
      said_once "$error"
    done < <(tailscale_errors)
    sleep 2
  done
}

main() {
  set -euo pipefail
  [ $# -eq 2 ] && [ -n "${MESH_AUTHKEY:-}" ] || { echo "MESH_AUTHKEY=<key> join-mesh.sh <login server> <hostname>" >&2; exit 2; }
  SERVER="$1"
  NAME="$2"
  OUT="$(mktemp)"
  SINCE="$(date '+%Y-%m-%d %H:%M:%S')"
  trap finish EXIT
  tailscale up --login-server="$SERVER" --authkey="$MESH_AUTHKEY" --hostname="$NAME" --accept-dns=false >"$OUT" 2>&1 &
  UP=$!
  wait_on_mesh
  [ -z "$UP" ] || { wait "$UP" || true; UP=""; }
  tailscale ip -4 | head -n1
}

if [[ "${BASH_SOURCE[0]}" == "$0" ]]; then main "$@"; fi
