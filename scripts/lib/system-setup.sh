. "$(dirname "${BASH_SOURCE[0]}")/fetched.sh"
. "$(dirname "${BASH_SOURCE[0]}")/node.sh"

DOCKER_VERSION=29.9.0
DOCKER_RPM_KEY_SHA256=e6c650e0700b1bf4868b693b30761b926844befc8a0acb7ac0dd9b1faf1b7423
DOCKER_APT_KEY_SHA256=1500c1f56fa9e26b9b8f42452a553675796ade0807cdce11975eb98170b3a570
DOCKER_RPM_KEY=/etc/pki/rpm-gpg/koala-docker.asc
DOCKER_RPM_REPO=/etc/yum.repos.d/koala-docker.repo
DOCKER_APT_KEY=/etc/apt/keyrings/koala-docker.asc
DOCKER_APT_LIST=/etc/apt/sources.list.d/koala-docker.list
DOCKER_INSTALL_DOCS=https://docs.docker.com/engine/install/
VM_TOOLS=(qemu-system-x86_64 qemu-img cloud-localds genisoimage ssh-keygen ssh)
INOTIFY_INSTANCES=1024
INOTIFY_CONF=/etc/sysctl.d/99-koala-inotify.conf
INOTIFY_LIVE=/proc/sys/fs/inotify/max_user_instances
OS_RELEASE=/etc/os-release
KVM_DEVICE=/dev/kvm
PODS=10.42.0.0/16
SUDO_PROMPT='  [sudo] your password, asked once for all of this: '
ROOT_WHY=()
ROOT_COMMANDS=()

die() {
  echo "$*" >&2
  exit 1
}

found() {
  type -P "$1" >/dev/null
}

as_root() {
  local why="$1" planned IFS=$'\x1f'
  shift
  for planned in "${ROOT_COMMANDS[@]}"; do
    [ "$planned" = "$*" ] && return 0
  done
  ROOT_WHY+=("$why")
  ROOT_COMMANDS+=("$*")
}

root_words() {
  local IFS=$'\x1f'
  read -r -a ROOT_WORDS <<< "$1"
}

root_line() {
  root_words "$1"
  local quoted
  quoted="$(printf '%q ' "${ROOT_WORDS[@]}")"
  echo "sudo ${quoted% }"
}

root_plan_shown() {
  local i said=""
  if [ "${#ROOT_COMMANDS[@]}" -eq 0 ]; then
    echo "Nothing on this computer needs root, so sudo is not asked"
    return 0
  fi
  echo "These run as root, with sudo, which asks your password once for all of them:"
  for i in "${!ROOT_COMMANDS[@]}"; do
    if [ "${ROOT_WHY[$i]}" != "$said" ]; then
      said="${ROOT_WHY[$i]}"
      echo "  ${said}"
    fi
    echo "    $(root_line "${ROOT_COMMANDS[$i]}")"
  done
}

root_plan_run() {
  local i keeper
  [ "${#ROOT_COMMANDS[@]}" -eq 0 ] && return 0
  sudo -v -p "$SUDO_PROMPT" || die "sudo did not let setup run these as root, so nothing was run as root; run npm run setup again to be asked again"
  ( while sleep 60; do sudo -n -v || exit 0; done ) >/dev/null 2>&1 3>&- &
  keeper=$!
  for i in "${!ROOT_COMMANDS[@]}"; do
    root_words "${ROOT_COMMANDS[$i]}"
    if ! sudo -- "${ROOT_WORDS[@]}"; then
      kill "$keeper"
      die "$(root_line "${ROOT_COMMANDS[$i]}") failed, so this did not finish: ${ROOT_WHY[$i]}. Fix what it said, then run npm run setup again."
    fi
  done
  kill "$keeper"
}

root_plan_begun() {
  ROOT_WHY=()
  ROOT_COMMANDS=()
  STAGE="$(mktemp -d)"
  trap 'rm -rf "$STAGE"' EXIT
}

root_plan_carried_out() {
  root_plan_shown
  root_plan_run
  rm -rf "$STAGE"
  trap - EXIT
}

os_field() {
  ( . "$OS_RELEASE" && echo "${!1:-}" )
}

node_wanted() {
  local dir tool
  if found node; then
    echo "Node.js $(node -v) is yours already and is left as it is"
    return 0
  fi
  pinned_node_fetched "$STAGE" >&2 || exit 1
  dir="/usr/local/lib/node-v${NODE_VERSION}-${NODE_PLATFORM}"
  as_root "Node.js ${NODE_VERSION}, the version Koala pins, into ${dir}" tar -xzf "$NODE_TARBALL" -C /usr/local/lib --no-same-owner
  for tool in node npm npx; do
    as_root "Node.js ${NODE_VERSION}, the version Koala pins, into ${dir}" ln -sfn "${dir}/bin/${tool}" "/usr/local/bin/${tool}"
  done
}

docker_engine_checked() {
  found docker || return 0
  docker --version 2>/dev/null | grep -q '^Docker version' && return 0
  {
    echo "docker on this computer is $(docker --version 2>/dev/null | head -1), not Docker Engine, which Koala's dev stack needs."
    if found rpm && rpm -q podman-docker >/dev/null 2>&1; then
      echo "It comes from podman-docker. Remove it with: sudo dnf remove podman-docker"
      echo "Podman itself and its containers stay; only its docker command goes. Then run this again."
    fi
  } >&2
  exit 1
}

docker_key_staged() {
  local url="$1" sha="$2" key="$STAGE/koala-docker.asc"
  fetched "$url" "$key" || die "Docker's signing key could not be fetched from ${url}; nothing was installed"
  echo "${sha}  ${key}" | sha256sum -c --quiet - >/dev/null 2>&1 \
    || die "Docker's signing key at ${url} is not the one Koala pins (its sha256 differs); nothing was installed"
}

docker_installed_wanted() {
  local id="$1" like="$2" release="$3" codename="$4" why distro version
  found docker && return 0
  if [ "$id" = fedora ] || [[ " $like " == *" fedora "* ]]; then
    why="Docker Engine ${DOCKER_VERSION}, from Docker's own repository for Fedora ${release}, signed by the key Koala pins"
    docker_key_staged https://download.docker.com/linux/fedora/gpg "$DOCKER_RPM_KEY_SHA256"
    cat > "$STAGE/koala-docker.repo" <<REPO
[koala-docker]
name=Docker CE for Fedora ${release}, signed by the key Koala pins
baseurl=https://download.docker.com/linux/fedora/${release}/\$basearch/stable
enabled=1
gpgcheck=1
gpgkey=file://${DOCKER_RPM_KEY}
REPO
    as_root "$why" install -D -m 644 "$STAGE/koala-docker.asc" "$DOCKER_RPM_KEY"
    as_root "$why" install -D -m 644 "$STAGE/koala-docker.repo" "$DOCKER_RPM_REPO"
    as_root "$why" dnf -y -q --setopt=install_weak_deps=False install \
      "docker-ce-${DOCKER_VERSION}" "docker-ce-cli-${DOCKER_VERSION}" containerd.io docker-buildx-plugin docker-compose-plugin
  elif [ "$id" = ubuntu ] || [ "$id" = debian ]; then
    why="Docker Engine ${DOCKER_VERSION}, from Docker's own repository for ${id} ${codename}, signed by the key Koala pins"
    docker_key_staged "https://download.docker.com/linux/${id}/gpg" "$DOCKER_APT_KEY_SHA256"
    echo "deb [arch=$(dpkg --print-architecture) signed-by=${DOCKER_APT_KEY}] https://download.docker.com/linux/${id} ${codename} stable" > "$STAGE/koala-docker.list"
    version="5:${DOCKER_VERSION}-1~${id}.${release}~${codename}"
    as_root "$why" install -D -m 644 "$STAGE/koala-docker.asc" "$DOCKER_APT_KEY"
    as_root "$why" install -D -m 644 "$STAGE/koala-docker.list" "$DOCKER_APT_LIST"
    as_root "$why" env DEBIAN_FRONTEND=noninteractive apt-get update -qq
    as_root "$why" env DEBIAN_FRONTEND=noninteractive apt-get install -y -qq \
      "docker-ce=${version}" "docker-ce-cli=${version}" containerd.io docker-buildx-plugin docker-compose-plugin
  else
    die "Docker Engine is not installed here, and setup installs it only from Docker's own repositories for the Fedora family, Debian and Ubuntu. Install it on ${id} as ${DOCKER_INSTALL_DOCS} says, then run npm run setup again."
  fi
}

docker_started_wanted() {
  found systemctl || die "systemctl is not here, so setup cannot start Docker at boot; start Docker Engine as your system does, then run npm run setup again"
  if systemctl is-enabled --quiet docker 2>/dev/null && systemctl is-active --quiet docker; then
    echo "Docker runs and starts at every boot already"
    return 0
  fi
  as_root "Docker starting now and at every boot" systemctl enable --now docker
}

docker_group_wanted() {
  local person="$1"
  if id -nG "$person" | tr ' ' '\n' | grep -qx docker; then
    echo "${person} may use Docker already"
    return 0
  fi
  as_root "you may use Docker (setup picks it up without logging out)" usermod -aG docker "$person"
}

firewall_wanted() {
  local sources
  found firewall-cmd && systemctl is-active --quiet firewalld || return 0
  sources="$(firewall-cmd --permanent --zone=trusted --list-sources)" \
    || die "firewall-cmd could not say which addresses firewalld trusts; run firewall-cmd --permanent --zone=trusted --list-sources to see why, then run npm run setup again"
  if [[ " $sources " == *" ${PODS} "* ]]; then
    echo "firewalld lets this computer's pods reach root on it already (${PODS} trusted)"
    return 0
  fi
  as_root "firewalld trusting this computer's pods (${PODS}), so they reach root on it" firewall-cmd --permanent --zone=trusted "--add-source=${PODS}"
  as_root "firewalld trusting this computer's pods (${PODS}), so they reach root on it" firewall-cmd --reload
}

inotify_wanted() {
  local now why
  now="$(cat "$INOTIFY_LIVE")"
  if [ "$now" -ge "$INOTIFY_INSTANCES" ]; then
    echo "fs.inotify.max_user_instances is ${now} already, enough for dev's watchers and the test k3s"
    return 0
  fi
  why="fs.inotify.max_user_instances raised from ${now} to ${INOTIFY_INSTANCES}, now and at every boot, for dev's watchers and the test k3s"
  echo "fs.inotify.max_user_instances = ${INOTIFY_INSTANCES}" > "$STAGE/$(basename "$INOTIFY_CONF")"
  as_root "$why" install -D -m 644 "$STAGE/$(basename "$INOTIFY_CONF")" "$INOTIFY_CONF"
  as_root "$why" sysctl -q -w "fs.inotify.max_user_instances=${INOTIFY_INSTANCES}"
}

vm_tools_missing() {
  local tool missing=()
  for tool in "${VM_TOOLS[@]}"; do
    found "$tool" || missing+=("$tool")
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

vm_tools_wanted() {
  local id="$1" like="$2" missing chosen installer packages why
  missing="$(vm_tools_missing)"
  if [ -z "$missing" ]; then
    echo "QEMU, cloud-localds and ssh for the VM suites are here already"
    return 0
  fi
  chosen="$(vm_packages "$id" "$like")" \
    || die "The VM suites need ${missing}, and setup installs them only with dnf (the Fedora family) or apt (Debian and Ubuntu). Install them on ${id} yourself, then run npm run setup again."
  read -r installer packages <<< "$chosen"
  why="QEMU, cloud-localds and ssh for the VM suites (${missing} missing)"
  if [ "$installer" = dnf ]; then
    as_root "$why" dnf -y -q --setopt=install_weak_deps=False install $packages
  else
    as_root "$why" env DEBIAN_FRONTEND=noninteractive apt-get update -qq
    as_root "$why" env DEBIAN_FRONTEND=noninteractive apt-get install -y -qq --no-install-recommends $packages
  fi
}

vm_tools_checked() {
  local missing
  missing="$(vm_tools_missing)"
  [ -z "$missing" ] || die "the VM suites' packages are installed but ${missing} is still not on the PATH"
  echo "QEMU, cloud-localds and ssh for the VM suites are here"
}

kvm_wanted() {
  local person="$1" device="$2" mode group
  [ -e "$device" ] \
    || die "${device} is not there: the VM suites (and ship's container layer) need hardware virtualization. Turn it on in the firmware (VT-x or AMD-V) and load the kvm module, then run npm run setup again."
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
  as_root "you may use ${device} (group ${group}), from your next login" usermod -aG "$group" "$person"
}

system_set_up() {
  local person os_id os_like os_release os_codename
  person="$(id -un)"
  os_id="$(os_field ID)"
  os_like="$(os_field ID_LIKE)"
  os_release="$(os_field VERSION_ID)"
  os_codename="$(os_field VERSION_CODENAME)"
  root_plan_begun
  node_wanted
  docker_engine_checked
  docker_installed_wanted "$os_id" "$os_like" "$os_release" "$os_codename"
  docker_started_wanted
  docker_group_wanted "$person"
  firewall_wanted
  inotify_wanted
  vm_tools_wanted "$os_id" "$os_like"
  kvm_wanted "$person" "$KVM_DEVICE"
  root_plan_carried_out
  vm_tools_checked
}
