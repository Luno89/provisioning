#!/usr/bin/env bash
set -euo pipefail
. "$(dirname "${BASH_SOURCE[0]}")/lib/fetched.sh"
. "$(dirname "${BASH_SOURCE[0]}")/lib/node.sh"

if [ "$(id -u)" -ne 0 ]; then
  echo "This needs root once: sudo bash scripts/setup-root.sh"
  exit 1
fi
if [ "$(uname -s)" != "Linux" ]; then
  echo "Nothing to do as root on $(uname -s): npm run setup installs Docker through Colima for you."
  exit 0
fi
PERSON="${SUDO_USER:-}"
if [ -z "$PERSON" ] || [ "$PERSON" = root ]; then
  echo "Run it with sudo as yourself (sudo bash scripts/setup-root.sh), so Docker is yours to use."
  exit 1
fi

DOCKER_VERSION=29.9.0
DOCKER_INSTALL_COMMIT=ada7a567e59b3935bd601bb21e422da50e80e376
DOCKER_INSTALL_SHA256=2b102d809152ea157a59f171319f489d971273b2d26dd7e9a6d1d737ce89289d

if command -v node >/dev/null 2>&1; then
  echo "Node.js $(node -v) is yours already and is left as it is"
else
  echo "Installing Node.js ${NODE_VERSION}, the version Koala pins"
  install_pinned_node
  echo "Node.js $(/usr/local/bin/node -v) is in /usr/local/bin"
fi

if command -v docker >/dev/null 2>&1 && ! docker --version 2>/dev/null | grep -q '^Docker version'; then
  echo "docker on this computer is $(docker --version 2>/dev/null | head -1), not Docker Engine, which Koala's dev stack needs."
  if command -v rpm >/dev/null 2>&1 && rpm -q podman-docker >/dev/null 2>&1; then
    echo "It comes from podman-docker. Remove it with: sudo dnf remove podman-docker"
    echo "Podman itself and its containers stay; only its docker command goes. Then run this again."
  fi
  exit 1
fi

os_id="$(. /etc/os-release && echo "${ID:-}")"
os_like="$(. /etc/os-release && echo "${ID_LIKE:-}")"
os_release="$(. /etc/os-release && echo "${VERSION_ID:-}")"

if ! command -v docker >/dev/null 2>&1 && [ "$os_id" != fedora ] && [[ " $os_like " == *" fedora "* ]]; then
  echo "Installing Docker CE ${DOCKER_VERSION} from Docker's Fedora ${os_release} repository (${os_id} is built on Fedora, and Docker's install script does not know it)"
  dnf -y -q --setopt=install_weak_deps=False install dnf-plugins-core
  dnf5 config-manager addrepo --overwrite --save-filename=docker-ce.repo --from-repofile=https://download.docker.com/linux/fedora/docker-ce.repo
  dnf -y -q --releasever="$os_release" --repo=docker-ce-stable makecache
  dnf -y --releasever="$os_release" install \
    "docker-ce-${DOCKER_VERSION}" "docker-ce-cli-${DOCKER_VERSION}" containerd.io docker-buildx-plugin docker-compose-plugin
fi

if ! command -v docker >/dev/null 2>&1; then
  echo "Installing Docker CE ${DOCKER_VERSION}"
  installer="$(mktemp)"
  fetched "https://raw.githubusercontent.com/docker/docker-install/${DOCKER_INSTALL_COMMIT}/install.sh" "$installer"
  echo "${DOCKER_INSTALL_SHA256}  ${installer}" | sha256sum -c --quiet - \
    || { rm -f "$installer"; echo "Docker's install script is not the one Koala pins (its sha256 differs); nothing was installed"; exit 1; }
  VERSION="$DOCKER_VERSION" sh "$installer"
  rm -f "$installer"
fi
systemctl enable --now docker
docker info >/dev/null || { echo "Docker did not start: systemctl status docker"; exit 1; }
echo "Docker runs"

if ! id -nG "$PERSON" | tr ' ' '\n' | grep -qx docker; then
  usermod -aG docker "$PERSON"
  echo "${PERSON} may use Docker (npm run setup picks it up without logging out)"
fi

if command -v firewall-cmd >/dev/null 2>&1 && systemctl is-active --quiet firewalld; then
  firewall-cmd --permanent --zone=trusted --add-source=10.42.0.0/16 >/dev/null
  firewall-cmd --reload >/dev/null
  echo "firewalld lets this computer's pods reach root on it (10.42.0.0/16 trusted)"
fi

rm -f /etc/sudoers.d/provisioning-platform

echo ""
echo "Done. Next, as yourself: npm run setup"
