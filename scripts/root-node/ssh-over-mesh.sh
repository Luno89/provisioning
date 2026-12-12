#!/usr/bin/env bash

GREEN='\033[0;32m'; RED='\033[0;31m'; NC='\033[0m'
ok()  { echo -e "  ${GREEN}✅${NC} $1"; }
die() { echo -e "  ${RED}❌${NC} $1"; exit 1; }

RECORD="${KOALA_ETC:-/etc/koala}/ssh-over-mesh"

open_ssh_publicly() {
  firewall-cmd --permanent --zone=public --add-service=ssh >/dev/null
  firewall-cmd --reload >/dev/null
  rm -f "$RECORD"
  ok "SSH answers from the internet again"
}

signed_in_over_mesh() {
  ss -tnH state established "( sport = :22 )" | awk '{print $3}' | grep -q "^$1:22$"
}

close_ssh_publicly() {
  local mesh_ip
  mesh_ip="$(tailscale ip -4 2>/dev/null | head -n1 || true)"
  [ -n "$mesh_ip" ] || die "this host is not on its mesh, so closing SSH to the internet would leave only the provider's console"
  signed_in_over_mesh "$mesh_ip" \
    || die "no SSH session arrives over the mesh (at ${mesh_ip}). Put your computer on the mesh with admin-machine.sh, sign in at ${mesh_ip}, and run this from that session"
  firewall-cmd --permanent --zone=koala-mesh --add-service=ssh >/dev/null
  firewall-cmd --permanent --zone=public --remove-service=ssh >/dev/null
  firewall-cmd --reload >/dev/null
  install -d -m 755 "$(dirname "$RECORD")"
  date -u +%FT%TZ > "$RECORD"
  ok "SSH answers only over the mesh, at ${mesh_ip}; if the mesh is down, the provider's console is the way in (ssh-over-mesh.sh --public opens it again)"
}

main() {
  set -euo pipefail
  [ "$(id -u)" -eq 0 ] || die "Run as root: this changes the firewall."
  if [ "${1:-}" = "--public" ]; then
    open_ssh_publicly
  else
    close_ssh_publicly
  fi
}

if [[ "${BASH_SOURCE[0]}" == "$0" ]]; then main "$@"; fi
