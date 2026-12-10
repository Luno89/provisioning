#!/usr/bin/env bash
set -euo pipefail

GREEN='\033[0;32m'; RED='\033[0;31m'; NC='\033[0m'
ok()  { echo -e "  ${GREEN}✅${NC} $1"; }
die() { echo -e "  ${RED}❌${NC} $1"; exit 1; }

REPO="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
K3S_DATA_DIR=/var/lib/rancher/k3s-provisioning-lunorica
K3S_UNIT=k3s-provisioning-lunorica.service
[ "$(id -u)" -eq 0 ] || die "Run as root: this installs and configures root's k3s."

CHANGED=0
write_if_changed() {
  local path="$1" wanted
  wanted="$(cat)"
  if [ -f "$path" ] && [ "$(cat "$path")" = "$wanted" ]; then return 0; fi
  install -d -m 755 "$(dirname "$path")"
  printf '%s\n' "$wanted" > "$path"
  CHANGED=1
}

write_if_changed /etc/rancher/k3s/config.yaml.d/koala-node-ports.yaml <<'CONF'
kube-proxy-arg+:
  - nodeport-addresses=127.0.0.1/32,100.64.0.0/10
CONF
write_if_changed /etc/rancher/k3s/config.yaml.d/koala-selinux.yaml <<'CONF'
selinux: true
CONF

K3S_KUBECONFIG_MODE=600 bash "$REPO/scripts/cluster.sh" install provisioning-lunorica || die "native k3s could not be installed"
semanage fcontext -l -C | grep -q "^${K3S_DATA_DIR} = /var/lib/rancher/k3s$" || semanage fcontext -a -e /var/lib/rancher/k3s "$K3S_DATA_DIR"
install -d -m 700 "$K3S_DATA_DIR"
restorecon -R /usr/local/bin/k3s /etc/systemd/system/k3s*
RESTORE_EXCLUDES=()
for live_dir in "${K3S_DATA_DIR}/agent/kubelet/pods" "${K3S_DATA_DIR}/agent/containerd"; do
  [ -d "$live_dir" ] && RESTORE_EXCLUDES+=(-e "$live_dir")
done
restorecon -R "${RESTORE_EXCLUDES[@]}" "$K3S_DATA_DIR"
ok "k3s, its unit and ${K3S_DATA_DIR} carry k3s-selinux's labels"

if [ "$CHANGED" = 1 ] && systemctl is-active --quiet "$K3S_UNIT"; then
  systemctl restart "$K3S_UNIT"
  ok "k3s restarted to take its new settings"
fi
bash "$REPO/scripts/cluster.sh" create provisioning-lunorica || die "the management cluster did not come up"
systemctl enable --quiet "$K3S_UNIT"
ok "k3s runs its pods confined by SELinux, starts again with root, and answers on its node ports only on 127.0.0.1 and the mesh, never on this host's public address"
