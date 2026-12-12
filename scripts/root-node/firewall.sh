#!/usr/bin/env bash

GREEN='\033[0;32m'; RED='\033[0;31m'; NC='\033[0m'
ok()  { echo -e "  ${GREEN}✅${NC} $1"; }
die() { echo -e "  ${RED}❌${NC} $1"; exit 1; }

RECORD="${KOALA_ETC:-/etc/koala}/ssh-over-mesh"
PODS=10.42.0.0/16

permanent() { firewall-cmd --permanent "$@" >/dev/null; }
holds() { firewall-cmd --permanent "$@" >/dev/null 2>&1; }
named() { firewall-cmd --permanent "$1" | tr ' ' '\n' | grep -qx "$2"; }

mesh_zone() {
  named --get-zones koala-mesh || permanent --new-zone=koala-mesh
  holds --zone=koala-mesh --query-interface=tailscale0 || permanent --zone=koala-mesh --add-interface=tailscale0
  holds --zone=koala-mesh --query-service=ssh || permanent --zone=koala-mesh --add-service=ssh
  holds --zone=koala-mesh --query-port=5001/tcp || permanent --zone=koala-mesh --add-port=5001/tcp
}

public_zone() {
  local service port rule
  if [ -f "$RECORD" ]; then
    if holds --zone=public --query-service=ssh; then permanent --zone=public --remove-service=ssh; fi
  else
    holds --zone=public --query-service=ssh || permanent --zone=public --add-service=ssh
  fi
  holds --zone=public --query-service=https || permanent --zone=public --add-service=https
  for service in http cockpit; do
    if holds --zone=public --query-service="$service"; then permanent --zone=public --remove-service="$service"; fi
  done
  for port in 6443 9100 10250; do
    rule="rule family=\"ipv4\" source address=\"${PODS}\" port port=\"${port}\" protocol=\"tcp\" accept"
    holds --zone=public --query-rich-rule="$rule" || permanent --zone=public --add-rich-rule="$rule"
  done
}

mesh_to_pods() {
  local rule
  named --get-policies koala-mesh-pods || permanent --new-policy=koala-mesh-pods
  holds --policy=koala-mesh-pods --query-ingress-zone=koala-mesh || permanent --policy=koala-mesh-pods --add-ingress-zone=koala-mesh
  holds --policy=koala-mesh-pods --query-egress-zone=public || permanent --policy=koala-mesh-pods --add-egress-zone=public
  rule="rule family=\"ipv4\" destination address=\"${PODS}\" accept"
  holds --policy=koala-mesh-pods --query-rich-rule="$rule" || permanent --policy=koala-mesh-pods --add-rich-rule="$rule"
}

main() {
  set -euo pipefail
  [ "$(id -u)" -eq 0 ] || die "Run as root: this changes the firewall."
  command -v firewall-cmd >/dev/null || die "firewalld is not installed; bootstrap.sh installs it"
  systemctl enable --quiet --now firewalld
  [ "$(firewall-cmd --get-default-zone)" = public ] || firewall-cmd --set-default-zone=public >/dev/null
  mesh_zone
  public_zone
  mesh_to_pods
  firewall-cmd --reload >/dev/null
  if [ -f "$RECORD" ]; then
    ok "firewalld: only 443 is reachable from outside, SSH only over the mesh; the mesh reaches this host on SSH and the image registry, and the management cluster's pods reach it only on the Kubernetes API, the kubelet and the node's metrics"
  else
    ok "firewalld: only 22 and 443 are reachable from outside; the mesh reaches this host on SSH and the image registry, and the management cluster's pods reach it only on the Kubernetes API, the kubelet and the node's metrics"
  fi
}

if [[ "${BASH_SOURCE[0]}" == "$0" ]]; then main "$@"; fi
