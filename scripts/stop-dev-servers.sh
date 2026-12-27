#!/usr/bin/env bash
stop_dev_servers() {
  local port pid
  if ! type -P lsof >/dev/null; then
    echo "lsof, which finds a dev server left running on a port, is not installed; npm run setup installs it, then run this again" >&2
    return 1
  fi
  for port in "$@"; do
    for pid in $(lsof -ti "tcp:${port}" -sTCP:LISTEN 2>/dev/null || true); do
      if [ "$(ps -o uid= -p "$pid" | tr -d ' ')" = "$(id -u)" ]; then kill "$pid" 2>/dev/null || true; fi
    done
  done
}

if [ "${BASH_SOURCE[0]}" = "$0" ]; then
  set -euo pipefail
  stop_dev_servers "$@"
fi
