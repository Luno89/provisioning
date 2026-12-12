#!/usr/bin/env bash

REPO_DIR="${REPO_DIR:-/opt/nowrinkles}"
ADMIN_KUBECONFIG="${ADMIN_KUBECONFIG:-/var/lib/rancher/k3s-provisioning-lunorica/kubeconfig.yaml}"
BACKEND_KUBECONFIG=/etc/koala/backend-kubeconfig
SYSTEMD=/etc/systemd/system
LAB_ANCHOR=/etc/pki/ca-trust/source/anchors/koala-lab.crt

GREEN='\033[0;32m'; YELLOW='\033[1;33m'; RED='\033[0;31m'; NC='\033[0m'
ok()   { echo -e "  ${GREEN}✅${NC} $1"; }
warn() { echo -e "  ${YELLOW}⚠${NC}  $1"; }
die()  { echo -e "  ${RED}❌${NC} $1"; exit 1; }

name_koala_group() {
  local file="$1" gid
  [ -f "$file" ] || die "${file}, root's compose settings, is not there; bootstrap.sh writes it"
  gid="$(getent group koala | cut -d: -f3)"
  [ -n "$gid" ] || die "the koala group has no id; Caddy makes its admin socket for that group alone"
  if grep -q '^KOALA_GID=' "$file"; then
    sed -i "s|^KOALA_GID=.*|KOALA_GID=${gid}|" "$file"
  else
    echo "KOALA_GID=${gid}" >> "$file"
  fi
}

koala_user() {
  id koala &>/dev/null || useradd --system --home-dir /var/lib/koala --shell /usr/sbin/nologin koala
  name_koala_group "${REPO_DIR}/.env"
  cat > /etc/tmpfiles.d/koala.conf <<CONF
d /run/koala-caddy 0750 root koala -
d /var/log/koala-caddy 0750 root koala -
CONF
  systemd-tmpfiles --create /etc/tmpfiles.d/koala.conf
  install -d -m 755 /etc/koala
  install -d -m 700 -o koala -g koala "${REPO_DIR}/apps/backend/data"
  find "${REPO_DIR}/apps/backend/data" -path "${REPO_DIR}/apps/backend/data/temporal-tls" -prune -o -exec chown koala:koala {} +
  chown koala:koala "${REPO_DIR}/apps/backend/.env"
  chmod 600 "${REPO_DIR}/apps/backend/.env"
  ok "the backend runs as koala, which owns its data, but for Temporal's TLS folder, Temporal's own, and its env, and may enter Caddy's admin and log folders"
}

backend_kubeconfig() {
  local kubectl said token server ca
  if [ ! -s "$ADMIN_KUBECONFIG" ]; then
    warn "there is no cluster yet, so the backend has no cluster account until this runs again"
    return 0
  fi
  kubectl=("${REPO_DIR}/bin/kubectl" --kubeconfig "$ADMIN_KUBECONFIG")
  "${kubectl[@]}" apply -f "${REPO_DIR}/k8s/root-backend/" >/dev/null
  until said="$("${kubectl[@]}" -n kube-system wait secret/koala-backend-token --for=jsonpath='{.data.token}' --timeout=-1s 2>&1)"; do
    case "$said" in
      *"timed out waiting"*) ;;
      *) die "the cluster will give the koala-backend account no token: $(printf '%s' "$said" | tail -n1)" ;;
    esac
  done
  token="$("${kubectl[@]}" -n kube-system get secret koala-backend-token -o jsonpath='{.data.token}' | base64 -d)"
  [ -n "$token" ] || die "the cluster gave the koala-backend account no token"
  server="$("${kubectl[@]}" config view --raw -o jsonpath='{.clusters[0].cluster.server}')"
  ca="$("${kubectl[@]}" config view --raw -o jsonpath='{.clusters[0].cluster.certificate-authority-data}')"
  ( umask 077; cat > "$BACKEND_KUBECONFIG" <<CONF
apiVersion: v1
kind: Config
clusters:
  - name: root
    cluster:
      server: ${server}
      certificate-authority-data: ${ca}
users:
  - name: koala-backend
    user:
      token: ${token}
contexts:
  - name: koala-backend
    context:
      cluster: root
      user: koala-backend
current-context: koala-backend
CONF
  )
  chown koala:koala "$BACKEND_KUBECONFIG"
  chmod 600 "$BACKEND_KUBECONFIG"
  ok "the backend reaches the cluster as koala-backend: root's Prometheus only"
}

service_units() {
  local lab_trust=""
  [ -f "$LAB_ANCHOR" ] && lab_trust="Environment=NODE_EXTRA_CA_CERTS=${LAB_ANCHOR}"
  cat > "${SYSTEMD}/nowrinkles.service" <<UNIT
[Unit]
Description=No Wrinkles platform: the backend
After=docker.service network-online.target nowrinkles-workers.service
Wants=nowrinkles-workers.service

[Service]
Type=simple
User=koala
Group=koala
WorkingDirectory=${REPO_DIR}
ExecStart=/usr/bin/npm run start -w apps/backend
Restart=always
RestartSec=10
Environment=NODE_ENV=production
Environment=HOME=/var/lib/koala
Environment=CADDY_ADMIN_SOCKET=/run/koala-caddy/admin.sock
Environment=CADDY_LOG=/var/log/koala-caddy/caddy.log
Environment=CADDY_CONFIG=${REPO_DIR}/Caddyfile
Environment=CADDY_TLS_ADDRESS=127.0.0.1:443
Environment=POOL_KUBECONFIG=${BACKEND_KUBECONFIG}
Environment=GIT_CONFIG_COUNT=1
Environment=GIT_CONFIG_KEY_0=safe.directory
Environment=GIT_CONFIG_VALUE_0=${REPO_DIR}
${lab_trust}
StateDirectory=koala
UMask=0077
NoNewPrivileges=yes
CapabilityBoundingSet=
AmbientCapabilities=
ProtectSystem=strict
ReadWritePaths=${REPO_DIR}/apps/backend/data /run/koala-caddy
ProtectHome=yes
PrivateTmp=yes
PrivateDevices=yes
ProtectKernelTunables=yes
ProtectKernelModules=yes
ProtectKernelLogs=yes
ProtectControlGroups=yes
ProtectClock=yes
ProtectHostname=yes
RestrictSUIDSGID=yes
RestrictRealtime=yes
RestrictNamespaces=yes
LockPersonality=yes
SystemCallArchitectures=native
RestrictAddressFamilies=AF_UNIX AF_INET AF_INET6 AF_NETLINK

[Install]
WantedBy=multi-user.target
UNIT

  cat > "${SYSTEMD}/nowrinkles-workers.service" <<UNIT
[Unit]
Description=No Wrinkles platform: the host, cluster and engine workers
After=docker.service network-online.target
Requires=docker.service
PartOf=nowrinkles.service

[Service]
Type=simple
WorkingDirectory=${REPO_DIR}
ExecStart=/usr/bin/npm run start:worker -w apps/backend
Restart=always
RestartSec=10
Environment=NODE_ENV=production
${lab_trust}

[Install]
WantedBy=multi-user.target
UNIT
  systemctl daemon-reload
  systemctl enable nowrinkles.service nowrinkles-workers.service >/dev/null 2>&1
  ok "nowrinkles.service runs the backend as koala, sandboxed; nowrinkles-workers.service runs the workers as root and restarts with it"
}

backup_timer() {
  local name="$1" when="$2" mode="$3"
  cat > "${SYSTEMD}/${name}.service" <<UNIT
[Unit]
Description=Koala root: ${mode} the encrypted off-box backup
After=docker.service network-online.target
Requires=docker.service

[Service]
Type=oneshot
Environment=REPO_DIR=${REPO_DIR}
ExecStart=/bin/bash ${REPO_DIR}/scripts/root-node/backup.sh ${mode}
UNIT
  cat > "${SYSTEMD}/${name}.timer" <<UNIT
[Unit]
Description=Koala root: ${mode} the backup on a schedule

[Timer]
OnCalendar=${when}
Persistent=true
RandomizedDelaySec=15min

[Install]
WantedBy=timers.target
UNIT
}

backups() {
  local said
  backup_timer koala-backup '*-*-* 03:30:00' backup
  backup_timer koala-backup-check 'Sun *-*-* 05:00:00' check
  systemctl daemon-reload
  . "${REPO_DIR}/scripts/root-node/backup-settings.sh"
  said="$(backup_settings_apart "${REPO_DIR}/apps/backend/.env" 2>&1)" || die "$said"
  if [ -f "$BACKUP_ENV" ]; then
    chown root:root "$BACKUP_ENV"
    chmod 600 "$BACKUP_ENV"
  fi
  if backups_on; then
    systemctl enable --now koala-backup.timer koala-backup-check.timer >/dev/null 2>&1
    ok "backups run nightly at 03:30 and are checked every Sunday (koala-backup.timer, koala-backup-check.timer)"
  else
    systemctl disable --now koala-backup.timer koala-backup-check.timer >/dev/null 2>&1 || true
    warn "backups are off: set BACKUP_REPOSITORY, BACKUP_PASSWORD, AWS_ACCESS_KEY_ID and AWS_SECRET_ACCESS_KEY in ${BACKUP_ENV}, root's alone (install -m 600 /dev/null ${BACKUP_ENV}), then run units.sh again"
  fi
}

main() {
  set -euo pipefail
  [ "$(id -u)" -eq 0 ] || die "Run as root: this writes systemd units and makes the koala user."
  koala_user
  backend_kubeconfig
  service_units
  backups
}

if [[ "${BASH_SOURCE[0]}" == "$0" ]]; then main "$@"; fi
