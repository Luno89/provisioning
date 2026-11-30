#!/usr/bin/env bash
set -euo pipefail

FRESH=0
[ "${1:-}" = "--fresh" ] && FRESH=1
LAB="${LAB:-0}"
RESTIC_VERSION=0.19.1
RESTIC_SHA256_AMD64=f415415624dcc452f2a02b8c33641791a8c6d6d3b65bbb3543fcf9a25151585c
RESTIC_SHA256_ARM64=a5f64aaab53d51e311fa3829124c5b703f2d14cf187d8640b6be3b2b49376465

GREEN='\033[0;32m'; YELLOW='\033[1;33m'; RED='\033[0;31m'; NC='\033[0m'
ok()   { echo -e "  ${GREEN}✅${NC} $1"; }
warn() { echo -e "  ${YELLOW}⚠${NC}  $1"; }
die()  { echo -e "  ${RED}❌${NC} $1"; exit 1; }

[ "$(id -u)" -eq 0 ] || die "Run as root — this writes kernel, dnf, journald, Docker, SSH and firewall settings."
SYSTEM="$(bash "$(dirname "${BASH_SOURCE[0]}")/almalinux.sh" /etc/os-release 2>&1)" || die "$SYSTEM"

write_if_changed() {
  local path="$1" wanted
  wanted="$(cat)"
  CHANGED=0
  if [ -f "$path" ] && [ "$(cat "$path")" = "$wanted" ]; then return 0; fi
  install -d -m 755 "$(dirname "$path")" 2>/dev/null || die "could not write ${path}: its folder could not be made"
  printf '%s\n' "$wanted" > "$path" 2>/dev/null || die "could not write ${path}"
  CHANGED=1
}

write_if_changed /etc/sysctl.d/90-koala.conf <<'CONF'
net.ipv4.conf.all.rp_filter = 2
net.ipv4.conf.default.rp_filter = 2
net.ipv4.conf.all.accept_redirects = 0
net.ipv4.conf.default.accept_redirects = 0
net.ipv6.conf.all.accept_redirects = 0
net.ipv6.conf.default.accept_redirects = 0
net.ipv4.conf.all.send_redirects = 0
net.ipv4.conf.default.send_redirects = 0
net.ipv4.conf.all.accept_source_route = 0
net.ipv6.conf.all.accept_source_route = 0
net.ipv4.conf.all.log_martians = 1
net.ipv4.tcp_syncookies = 1
kernel.kptr_restrict = 2
kernel.dmesg_restrict = 1
kernel.yama.ptrace_scope = 1
fs.protected_hardlinks = 1
fs.protected_symlinks = 1
fs.protected_fifos = 2
fs.protected_regular = 2
fs.suid_dumpable = 0
CONF
sysctl --system >/dev/null
ok "kernel: no redirects or source routing, loose reverse-path checks, kernel pointers and dmesg hidden, ptrace limited"

dnf install -y -q dnf-automatic yum-utils bzip2 >/dev/null
if [ "$(restic version 2>/dev/null | awk '{print $2}')" != "$RESTIC_VERSION" ]; then
  case "$(uname -m)" in
    x86_64) RESTIC_ARCH=amd64; RESTIC_SHA256="$RESTIC_SHA256_AMD64" ;;
    aarch64) RESTIC_ARCH=arm64; RESTIC_SHA256="$RESTIC_SHA256_ARM64" ;;
    *) die "restic is pinned for amd64 and arm64, and this host is $(uname -m)" ;;
  esac
  RESTIC_DOWNLOAD="$(mktemp)"
  curl -fsSL "https://github.com/restic/restic/releases/download/v${RESTIC_VERSION}/restic_${RESTIC_VERSION}_linux_${RESTIC_ARCH}.bz2" -o "$RESTIC_DOWNLOAD"
  echo "${RESTIC_SHA256}  ${RESTIC_DOWNLOAD}" | sha256sum -c --quiet - || { rm -f "$RESTIC_DOWNLOAD"; die "restic's download is not the one Koala pins (its sha256 differs)"; }
  bunzip2 -c "$RESTIC_DOWNLOAD" > /usr/local/bin/restic
  chmod 755 /usr/local/bin/restic
  rm -f "$RESTIC_DOWNLOAD"
fi
ok "restic $RESTIC_VERSION, from its release with a pinned checksum"
REBOOT=when-needed
[ "$LAB" -eq 1 ] && REBOOT=never
write_if_changed /etc/dnf/automatic.conf <<CONF
[commands]
upgrade_type = security
random_sleep = 0
download_updates = yes
apply_updates = yes
reboot = ${REBOOT}
reboot_command = "shutdown -r 04:30 'Rebooting after applying security updates'"

[emitters]
emit_via = stdio

[base]
debuglevel = 1
CONF
write_if_changed /usr/local/sbin/koala-restart-services <<'SCRIPT'
#!/usr/bin/env bash
set -euo pipefail
needs-restarting -s | while read -r unit; do
  case "$unit" in
    docker.service|containerd.service|k3s*.service|nowrinkles*.service|tailscaled.service|dnf-automatic*.service) ;;
    *) systemctl try-restart "$unit" ;;
  esac
done
SCRIPT
chmod 755 /usr/local/sbin/koala-restart-services
write_if_changed /etc/systemd/system/dnf-automatic.service.d/90-koala.conf <<'CONF'
[Service]
ExecStartPost=/usr/local/sbin/koala-restart-services
CONF
[ "$CHANGED" = 0 ] || systemctl daemon-reload
systemctl enable --quiet --now dnf-automatic.timer
if [ "$REBOOT" = when-needed ]; then
  ok "security updates install daily; a restart they need happens at 04:30, and services on old libraries restart themselves (Docker, k3s, Tailscale and Koala wait for that)"
else
  ok "security updates install daily; a lab never restarts itself for one"
fi

write_if_changed /etc/systemd/journald.conf.d/90-koala.conf <<'CONF'
[Journal]
Storage=persistent
SystemMaxUse=1G
MaxRetentionSec=14day
CONF
if [ "$CHANGED" = 1 ]; then
  install -d -m 2755 -g systemd-journal /var/log/journal && restorecon -R /var/log/journal && systemd-tmpfiles --create --prefix /var/log/journal \
    && systemctl restart systemd-journald && journalctl --flush || die "journald did not restart with Koala's settings"
fi
ok "the journal is kept on disk, at most 1 GB and 14 days"

DAEMON=/etc/docker/daemon.json
install -d -m 755 /etc/docker
MERGED="$(node -e '
  const fs = require("fs");
  let held = {};
  try { held = JSON.parse(fs.readFileSync(process.argv[1], "utf8")); } catch {}
  const wanted = { "selinux-enabled": true, "no-new-privileges": true, "live-restore": true, "log-driver": "local", "log-opts": { "max-size": "20m", "max-file": "5" } };
  console.log(JSON.stringify({ ...held, ...wanted }, null, 2));
' "$DAEMON")"
if [ "$(cat "$DAEMON" 2>/dev/null)" != "$MERGED" ]; then
  printf '%s\n' "$MERGED" > "$DAEMON"
  if [ "$FRESH" -eq 1 ]; then
    systemctl restart docker
    ok "Docker: containers confined by SELinux, no container gains privileges, logs rotate at 5 × 20 MB, containers outlive a Docker restart"
  else
    warn "Docker's new settings (SELinux, no-new-privileges, log rotation, live-restore) take effect at its next restart; the next reboot does it"
  fi
else
  ok "Docker: containers confined by SELinux, no container gains privileges, logs rotate at 5 × 20 MB, containers outlive a Docker restart"
fi

if [ -d /etc/cloud ] && [ ! -f /etc/cloud/cloud-init.disabled ]; then
  touch /etc/cloud/cloud-init.disabled
fi
ok "cloud-init does not run again on the next boot"

ADMIN_RECORD=/etc/koala/admin-user
ADMIN="$(cat "$ADMIN_RECORD" 2>/dev/null || true)"
[ -n "$ADMIN" ] || ADMIN="${SUDO_USER:-}"
if [ -z "$ADMIN" ] || [ "$ADMIN" = root ]; then
  ADMIN="${ADMIN_USER:-koala-admin}"
  if ! id "$ADMIN" &>/dev/null; then
    [ -s /root/.ssh/authorized_keys ] || die "root has no SSH key and no admin user signed in with sudo: sign in as a user with your key and sudo, and run this again"
    useradd --create-home --shell /bin/bash --groups wheel "$ADMIN"
    install -d -m 700 -o "$ADMIN" -g "$ADMIN" "/home/${ADMIN}/.ssh"
    install -m 600 -o "$ADMIN" -g "$ADMIN" /root/.ssh/authorized_keys "/home/${ADMIN}/.ssh/authorized_keys"
    echo "${ADMIN} ALL=(ALL) NOPASSWD:ALL" > "/etc/sudoers.d/90-${ADMIN}"
    chmod 440 "/etc/sudoers.d/90-${ADMIN}"
    visudo -cf "/etc/sudoers.d/90-${ADMIN}" >/dev/null || die "the sudo rule for ${ADMIN} does not parse"
    warn "made ${ADMIN} with root's SSH keys and sudo; sign in as ${ADMIN} from now on, since root cannot"
  fi
fi
ADMIN_HOME="$(getent passwd "$ADMIN" | cut -d: -f6)"
[ -s "${ADMIN_HOME}/.ssh/authorized_keys" ] || die "${ADMIN} has no SSH key in ${ADMIN_HOME}/.ssh/authorized_keys, so turning passwords off would lock everyone out"
install -d -m 755 /etc/koala
[ -f "$ADMIN_RECORD" ] || echo "$ADMIN" > "$ADMIN_RECORD"
write_if_changed /etc/ssh/sshd_config.d/10-koala.conf <<CONF
PermitRootLogin no
PasswordAuthentication no
KbdInteractiveAuthentication no
PubkeyAuthentication yes
AllowUsers ${ADMIN}
MaxAuthTries 3
X11Forwarding no
AllowAgentForwarding no
CONF
if [ "$CHANGED" = 1 ]; then
  sshd -t || { rm -f /etc/ssh/sshd_config.d/10-koala.conf; die "the SSH settings do not parse; nothing was changed"; }
  systemctl reload sshd
fi
ok "SSH: keys only, no root login, only ${ADMIN} (host key $(ssh-keygen -lf /etc/ssh/ssh_host_ed25519_key.pub | awk '{print $2}'); write it down)"

bash "$(dirname "${BASH_SOURCE[0]}")/firewall.sh"

K3S_UNIT=k3s-provisioning-lunorica.service
write_if_changed /etc/rancher/k3s/config.yaml.d/koala-node-ports.yaml <<'CONF'
kube-proxy-arg+:
  - nodeport-addresses=127.0.0.1/32,100.64.0.0/10
CONF
PORTS_CHANGED="$CHANGED"
write_if_changed /etc/rancher/k3s/config.yaml.d/koala-selinux.yaml <<'CONF'
selinux: true
CONF
if [ "$PORTS_CHANGED" = 1 ] || [ "$CHANGED" = 1 ]; then
  if systemctl is-active --quiet "$K3S_UNIT"; then
    systemctl restart "$K3S_UNIT"
    ok "k3s restarted, so kube-proxy takes the node port addresses and its pods run confined by SELinux"
  fi
fi
ok "k3s runs its pods confined by SELinux"
ok "k3s answers on its node ports only on 127.0.0.1 and the mesh, never on this host's public address (kube-proxy's rules run before firewalld's)"
