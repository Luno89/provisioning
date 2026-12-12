#!/usr/bin/env bash
. "$(dirname "${BASH_SOURCE[0]}")/../lib/fetched.sh"

GREEN='\033[0;32m'; RED='\033[0;31m'; NC='\033[0m'
ok()  { echo -e "  ${GREEN}✅${NC} $1"; }
die() { echo -e "  ${RED}❌${NC} $1"; exit 1; }

COSIGN_VERSION=3.1.3
COSIGN_SHA256=4629c757b7618056f8ddd7e2625ae9fdd94c0372a65049520bc7d9df9efc7f71
DOCKER_FINGERPRINT=060A61C51B558A7F742B77AAC52FEB6B621E9F35
NODESOURCE_FINGERPRINT=242B813831AF09562B6C46F76B88DA4E3AF28A14
TAILSCALE_FINGERPRINT=2596A99EAAB33821893C0A79458CA832957F5868
RANCHER_FINGERPRINT=C8CFF216455126E9B9C918BE925EA29AE257814A
NODE_MAJOR=22
DOCKER_VERSION=29.9.0
TAILSCALE_VERSION=1.104.1
CONTAINERD_PACKAGE=2.4.1-2
BUILDX_PACKAGE=0.38.0-1
COMPOSE_PACKAGE=5.6.0-1
K3S_SELINUX_PACKAGE=1.6-1
KEYS=/etc/pki/rpm-gpg
REPOS=/etc/yum.repos.d
COSIGN=/usr/local/bin/cosign

base_packages() {
  local kernel
  dnf install -y -q --setopt=install_weak_deps=False git curl bind-utils nmap-ncat gnupg2 ca-certificates firewalld container-selinux policycoreutils-python-utils iproute tar >/dev/null
  systemctl enable --quiet --now firewalld
  ok "git, curl, dig, nc, gnupg, firewalld and container-selinux present"
  kernel="$(uname -r)"
  rpm -q --quiet "kernel-modules-extra-${kernel}" || dnf install -y -q "kernel-modules-extra-${kernel}" >/dev/null \
    || die "the running kernel ${kernel} has no kernel-modules-extra in AlmaLinux's repositories any more, and Docker, k3s and Tailscale need its netfilter modules: run dnf upgrade, reboot into the newest kernel, and run bootstrap.sh again"
  ok "the netfilter modules Docker, k3s and Tailscale need are there for the running kernel ${kernel}"
}

arch_of() {
  case "$1" in
    x86_64) ARCH=amd64 ;;
    aarch64) ARCH=arm64 ;;
    *) die "root runs on x86_64 or aarch64, and this host is $1" ;;
  esac
}

primaries_of() {
  gpg --show-keys --with-colons "$1" 2>/dev/null | awk -F: '/^pub/ { want = 1; next } /^fpr/ && want { print $10; want = 0 }'
}

dnf_source() {
  local name="$1" key_url="$2" fingerprint="$3" baseurl="$4" signed_metadata="$5" priority="$6" key="${KEYS}/koala-$1.asc" fetched primaries
  primaries=""
  if [ -s "$key" ]; then
    primaries="$(primaries_of "$key")"
  fi
  if [ "$primaries" != "$fingerprint" ]; then
    fetched="$(mktemp)"
    fetched "$key_url" "$fetched"
    primaries="$(primaries_of "$fetched")"
    [ "$primaries" = "$fingerprint" ] || { rm -f "$fetched"; die "the ${name} signing key at ${key_url} is not ${fingerprint} alone; refusing to trust it"; }
    install -m 644 "$fetched" "$key"
    rm -f "$fetched"
  fi
  rpm --import "$key"
  cat > "${REPOS}/koala-${name}.repo" <<REPO
[koala-${name}]
name=${name}, signed by ${fingerprint}
baseurl=${baseurl}
enabled=1
gpgcheck=1
repo_gpgcheck=${signed_metadata}
gpgkey=file://${key}
priority=${priority}
REPO
}

signed_sources() {
  dnf_source docker https://download.docker.com/linux/rhel/gpg "$DOCKER_FINGERPRINT" "https://download.docker.com/linux/rhel/10/\$basearch/stable" 0 99
  dnf_source nodesource https://rpm.nodesource.com/gpgkey/ns-operations-public.key "$NODESOURCE_FINGERPRINT" "https://rpm.nodesource.com/pub_${NODE_MAJOR}.x/nodistro/nodejs/\$basearch" 0 9
  dnf_source tailscale https://pkgs.tailscale.com/stable/rhel/10/repo.gpg "$TAILSCALE_FINGERPRINT" "https://pkgs.tailscale.com/stable/rhel/10/\$basearch" 1 99
  dnf_source rancher-k3s https://rpm.rancher.io/public.key "$RANCHER_FINGERPRINT" "https://rpm.rancher.io/k3s/stable/common/centos/9/noarch" 0 99
}

node_wanted() {
  ! command -v node &>/dev/null || [ "$(node -v | sed 's/v\([0-9]*\).*/\1/')" -lt "$NODE_MAJOR" ]
}

programs() {
  if ! command -v docker &>/dev/null; then
    dnf install -y -q --setopt=install_weak_deps=False "docker-ce-${DOCKER_VERSION}-1.el10" "docker-ce-cli-${DOCKER_VERSION}-1.el10" "containerd.io-${CONTAINERD_PACKAGE}.el10" \
      "docker-buildx-plugin-${BUILDX_PACKAGE}.el10" "docker-compose-plugin-${COMPOSE_PACKAGE}.el10" >/dev/null
    ok "Docker installed from Docker's signed repository"
  else
    ok "Docker already present"
  fi
  systemctl enable --quiet --now docker
  if node_wanted; then
    dnf install -y -q nodejs >/dev/null
    ok "Node $(node -v) installed from NodeSource's signed repository"
  else
    ok "Node $(node -v) already present"
  fi
  command -v tailscale >/dev/null || dnf install -y -q "tailscale-${TAILSCALE_VERSION}" >/dev/null
  systemctl enable --quiet --now tailscaled
  ok "Tailscale $(tailscale version | head -1) present"
  rpm -q --quiet k3s-selinux || dnf install -y -q "k3s-selinux-${K3S_SELINUX_PACKAGE}.el9" >/dev/null
  ok "k3s-selinux $(rpm -q --qf '%{VERSION}-%{RELEASE}' k3s-selinux) present, so k3s and its files carry their SELinux types"
}

cosign_pinned() {
  local fetched
  if [ "$("$COSIGN" version 2>/dev/null | awk '/GitVersion/ {print $2}')" != "v${COSIGN_VERSION}" ]; then
    fetched="$(mktemp)"
    fetched "https://github.com/sigstore/cosign/releases/download/v${COSIGN_VERSION}/cosign-linux-${ARCH}" "$fetched"
    echo "${COSIGN_SHA256}  ${fetched}" | sha256sum -c --quiet - || { rm -f "$fetched"; die "cosign ${COSIGN_VERSION} does not match its pinned checksum"; }
    install -m 755 "$fetched" "$COSIGN"
    rm -f "$fetched"
  fi
  ok "cosign v${COSIGN_VERSION}, which checks that GitHub built each release's image"
}

main() {
  set -euo pipefail
  [ "$(id -u)" -eq 0 ] || die "Run as root: this installs root's packages."
  base_packages
  arch_of "$(uname -m)"
  signed_sources
  programs
  cosign_pinned
}

if [[ "${BASH_SOURCE[0]}" == "$0" ]]; then main "$@"; fi
