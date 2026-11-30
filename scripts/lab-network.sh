#!/usr/bin/env bash
set -euo pipefail

BRIDGE=koala-lab
GATEWAY=10.88.0.1/24
LAB=10.88.0.0/24
TABLE=koala_lab
ROOT_ADDRESS=10.88.0.2
LAB_DOMAIN=koala-lab.internal
ALLOW=/etc/qemu/bridge.conf
STATE=/run/koala-lab

die() { echo "lab-network: $1" >&2; exit 1; }
[ "$(id -u)" -eq 0 ] || die "run as root: this adds and removes the daily run's network"

up() {
  install -d -m 700 "$STATE"
  if ! ip link show "$BRIDGE" >/dev/null 2>&1; then
    ip link add "$BRIDGE" type bridge
    ip addr add "$GATEWAY" dev "$BRIDGE"
  fi
  ip link set "$BRIDGE" up
  if systemctl is-active --quiet firewalld; then
    [ "$(firewall-cmd --get-zone-of-interface="$BRIDGE" 2>/dev/null || true)" = trusted ] \
      || firewall-cmd --zone=trusted --add-interface="$BRIDGE" >/dev/null || die "firewalld would not trust ${BRIDGE} for this run"
  fi
  nft list table inet "$TABLE" >/dev/null 2>&1 || nft -f - <<NFT || die "the lab's NAT could not be added"
table inet ${TABLE} {
  chain postrouting {
    type nat hook postrouting priority srcnat; policy accept;
    ip saddr ${LAB} oifname != "${BRIDGE}" masquerade
  }
}
NFT
  if [ "$(sysctl -n net.ipv4.ip_forward)" != 1 ]; then
    : > "$STATE/forwarding-was-off"
    sysctl -q -w net.ipv4.ip_forward=1
  fi
  systemctl is-active --quiet systemd-resolved || die "the daily run sends ${LAB_DOMAIN} names to its root through systemd-resolved, which is not running here"
  resolvectl dns "$BRIDGE" "$ROOT_ADDRESS"
  resolvectl domain "$BRIDGE" "~${LAB_DOMAIN}"
  install -d -m 755 "$(dirname "$ALLOW")"
  if ! grep -qx "allow ${BRIDGE}" "$ALLOW" 2>/dev/null; then
    echo "allow ${BRIDGE}" >> "$ALLOW"
    : > "$STATE/allowed"
  fi
  echo "lab-network: ${BRIDGE} is up at ${GATEWAY}, and ${LAB_DOMAIN} names go to ${ROOT_ADDRESS}"
}

down() {
  if [ -f "$STATE/allowed" ] && [ -f "$ALLOW" ]; then
    sed -i "/^allow ${BRIDGE}\$/d" "$ALLOW"
  fi
  if [ -f "$STATE/forwarding-was-off" ]; then sysctl -q -w net.ipv4.ip_forward=0; fi
  if nft list table inet "$TABLE" >/dev/null 2>&1; then nft delete table inet "$TABLE"; fi
  if systemctl is-active --quiet firewalld && [ "$(firewall-cmd --get-zone-of-interface="$BRIDGE" 2>/dev/null || true)" = trusted ]; then
    firewall-cmd --zone=trusted --remove-interface="$BRIDGE" >/dev/null
  fi
  if ip link show "$BRIDGE" >/dev/null 2>&1; then ip link delete "$BRIDGE"; fi
  rm -rf "${STATE:?}"
  echo "lab-network: ${BRIDGE} is gone"
}

case "${1:-}" in
  up) up ;;
  down) down ;;
  *) die "usage: lab-network.sh up|down" ;;
esac
