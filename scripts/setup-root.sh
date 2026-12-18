#!/usr/bin/env bash
. "$(dirname "${BASH_SOURCE[0]}")/lib/fetched.sh"
. "$(dirname "${BASH_SOURCE[0]}")/lib/node.sh"

DOCKER_VERSION=29.9.0
DOCKER_INSTALL_COMMIT=ada7a567e59b3935bd601bb21e422da50e80e376
DOCKER_INSTALL_SHA256=2b102d809152ea157a59f171319f489d971273b2d26dd7e9a6d1d737ce89289d
VM_TOOLS=(qemu-system-x86_64 qemu-img cloud-localds genisoimage ssh-keygen ssh)
INOTIFY_INSTANCES=1024
INOTIFY_CONF=/etc/sysctl.d/99-koala-inotify.conf

die() {
  echo "$*" >&2
  exit 1
}

vm_tools_missing() {
  local tool missing=()
  for tool in "${VM_TOOLS[@]}"; do
    type -P "$tool" >/dev/null || missing+=("$tool")
  done
  echo "${missing[*]}"
}

vm_packages() {
  local id="$1" like="$2"
  if [ "$id" = fedora ] || [[ " $like " == *" fedora "* ]]; then
    echo "dnf qemu-system-x86-core qemu-img cloud-utils genisoimage openssh-clients"
  elif [ "$id" = debian ] || [[ " $like " == *" debian "* ]]; then
    echo "apt-get qemu-system-x86 qemu-utils cloud-image-utils genisoimage openssh-client"
  else
    return 1
  fi
}

vm_tools_installed() {
  local id="$1" like="$2" missing chosen installer packages
  missing="$(vm_tools_missing)"
  if [ -z "$missing" ]; then
    echo "QEMU, cloud-localds and ssh for the VM suites are here already"
    return 0
  fi
  chosen="$(vm_packages "$id" "$like")" \
    || die "The VM suites need ${missing}, and this script installs them only with dnf (the Fedora family) or apt (Debian and Ubuntu). Install them on ${id} yourself, then run this again."
  read -r installer packages <<< "$chosen"
  echo "Installing ${packages} for the VM suites (${missing} missing)"
  if [ "$installer" = dnf ]; then
    dnf -y -q --setopt=install_weak_deps=False install $packages \
      || die "dnf could not install ${packages}; install what gives ${missing} on ${id} yourself, then run this again"
  else
    DEBIAN_FRONTEND=noninteractive apt-get update -qq \
      && DEBIAN_FRONTEND=noninteractive apt-get install -y -qq --no-install-recommends $packages \
      || die "apt could not install ${packages}; install what gives ${missing} on ${id} yourself, then run this again"
  fi
  missing="$(vm_tools_missing)"
  [ -z "$missing" ] || die "${packages} are installed but ${missing} is still not on the PATH"
  echo "QEMU, cloud-localds and ssh for the VM suites are installed"
}

kvm_usable() {
  local person="$1" device="$2" mode group
  [ -e "$device" ] \
    || die "${device} is not there: the VM suites (and ship's container layer) need hardware virtualization. Turn it on in the firmware (VT-x or AMD-V) and load the kvm module, then run this again."
  mode="$(stat -c %a "$device")"
  if [ $(( ${mode: -1} & 6 )) -eq 6 ]; then
    echo "anyone here may use ${device}"
    return 0
  fi
  group="$(stat -c %G "$device")"
  if id -nG "$person" | tr ' ' '\n' | grep -qx "$group"; then
    echo "${person} may use ${device} already (group ${group})"
    return 0
  fi
  usermod -aG "$group" "$person"
  echo "${person} may use ${device} (group ${group}) from their next login"
}

inotify_instances_raised() {
  local conf="$1" now
  now="$(sysctl -n fs.inotify.max_user_instances)"
  if [ "$now" -ge "$INOTIFY_INSTANCES" ]; then
    echo "fs.inotify.max_user_instances is ${now} already, enough for dev's watchers and the test k3s"
    return 0
  fi
  echo "fs.inotify.max_user_instances = ${INOTIFY_INSTANCES}" > "$conf"
  sysctl -q -w "fs.inotify.max_user_instances=${INOTIFY_INSTANCES}"
  echo "fs.inotify.max_user_instances raised from ${now} to ${INOTIFY_INSTANCES}, now and at every boot (${conf})"
}

main() {
  set -euo pipefail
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

  inotify_instances_raised "$INOTIFY_CONF"
  vm_tools_installed "$os_id" "$os_like"
  kvm_usable "$PERSON" /dev/kvm

  echo ""
  echo "Done. Next, as yourself: npm run setup"
}

if [[ "${BASH_SOURCE[0]}" == "$0" ]]; then main "$@"; fi
