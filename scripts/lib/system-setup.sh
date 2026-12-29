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
PROGRAMS=(unzip lsof bwrap)
PROGRAMS_WHY="unzip and lsof, which setup and the dev stack run, and bubblewrap, which coding agents run inside"
VM_TOOLS=(qemu-system-x86_64 qemu-img xorriso ssh-keygen ssh)
QEMU_KVM=/usr/libexec/qemu-kvm
QEMU_LINK=/usr/local/bin/qemu-system-x86_64
INOTIFY_INSTANCES=1024
INOTIFY_CONF=/etc/sysctl.d/99-koala-inotify.conf
INOTIFY_LIVE=/proc/sys/fs/inotify/max_user_instances
OS_RELEASE=/etc/os-release
KVM_DEVICE=/dev/kvm
PODS=10.42.0.0/16
SUDO_PROMPT='  [sudo] your password, asked once for all of this: '
DOWNLOADS_WHY="Downloads, as you, each checked against the sha256 Koala pins before root is given it"
ROOT_STAGES=(first you root)
ROOT_STAGE=()
ROOT_WHY=()
ROOT_COMMANDS=()

die() {
  echo "$*" >&2
  exit 1
}

found() {
  type -P "$1" >/dev/null
}

planned_as() {
  local stage="$1" why="$2" IFS=$'\x1f'
  shift 2
  ROOT_STAGE+=("$stage")
  ROOT_WHY+=("$why")
  ROOT_COMMANDS+=("$*")
}

as_root_first() {
  planned_as first "$@"
}

as_root() {
  planned_as root "$@"
}

downloaded_as_you() {
  planned_as you "$DOWNLOADS_WHY" fetched_checked "$@"
}

root_words() {
  local IFS=$'\x1f'
  read -r -a ROOT_WORDS <<< "$1"
}

root_line() {
  root_words "$1"
  local quoted
  if [ "${ROOT_WORDS[0]}" = fetched_checked ]; then
    echo "you: ${ROOT_WORDS[1]}"
    return 0
  fi
  quoted="$(printf '%q ' "${ROOT_WORDS[@]}")"
  echo "sudo ${quoted% }"
}

root_plan_shown() {
  local stage i said=""
  if [ "${#ROOT_COMMANDS[@]}" -eq 0 ]; then
    echo "Nothing on this computer needs root, so sudo is not asked"
    return 0
  fi
  echo "These run as root, with sudo, which asks your password once for all of them; what says you: runs as you:"
  for stage in "${ROOT_STAGES[@]}"; do
    for i in "${!ROOT_COMMANDS[@]}"; do
      [ "${ROOT_STAGE[$i]}" = "$stage" ] || continue
      if [ "${ROOT_WHY[$i]}" != "$said" ]; then
        said="${ROOT_WHY[$i]}"
        echo "  ${said}"
      fi
      echo "    $(root_line "${ROOT_COMMANDS[$i]}")"
    done
  done
}

fetched_checked() {
  local url="$1" sha="$2" file="$3" what="$4"
  fetched "$url" "$file" || die "${what} could not be fetched from ${url}, so nothing that needs it was installed"
  echo "${sha}  ${file}" | sha256sum -c --quiet - >/dev/null 2>&1 \
    || die "${what} at ${url} is not the one Koala pins (its sha256 differs), so nothing that needs it was installed"
}

sudo_asked() {
  [ -n "${SUDO_KEEPER:-}" ] && return 0
  sudo -v -p "$SUDO_PROMPT" || die "sudo did not let setup run these as root, so nothing was run as root; run npm run setup again to be asked again"
  ( while sleep 60; do sudo -n -v || exit 0; done ) >/dev/null 2>&1 3>&- &
  SUDO_KEEPER=$!
}

sudo_kept_no_longer() {
  [ -n "${SUDO_KEEPER:-}" ] || return 0
  kill "$SUDO_KEEPER" 2>/dev/null || true
  SUDO_KEEPER=""
}

root_plan_run() {
  local stage i
  for stage in "${ROOT_STAGES[@]}"; do
    for i in "${!ROOT_COMMANDS[@]}"; do
      [ "${ROOT_STAGE[$i]}" = "$stage" ] || continue
      root_words "${ROOT_COMMANDS[$i]}"
      if [ "$stage" = you ]; then
        "${ROOT_WORDS[@]}"
        continue
      fi
      sudo_asked
      if ! sudo -- "${ROOT_WORDS[@]}"; then
        sudo_kept_no_longer
        die "$(root_line "${ROOT_COMMANDS[$i]}") failed, so this did not finish: ${ROOT_WHY[$i]}. Fix what it said, then run npm run setup again."
      fi
    done
  done
  sudo_kept_no_longer
}

root_plan_begun() {
  ROOT_STAGE=()
  ROOT_WHY=()
  ROOT_COMMANDS=()
  SUDO_KEEPER=""
  STAGE="$(mktemp -d)"
  trap 'sudo_kept_no_longer; rm -rf "$STAGE"' EXIT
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

os_read() {
  local platform like
  platform="$(os_field PLATFORM_ID)"
  like="$(os_field ID_LIKE)"
  OS_ID="$(os_field ID)"
  OS_CODENAME="$(os_field VERSION_CODENAME)"
  OS_NUMBER="$(os_field VERSION_ID)"
  if [ "$OS_ID" = fedora ]; then
    OS_FAMILY=fedora
  elif [[ "$platform" == platform:f[0-9]* ]]; then
    OS_FAMILY=fedora
    OS_NUMBER="${platform#platform:f}"
  elif [[ "$platform" == platform:el[0-9]* ]]; then
    OS_FAMILY=el
    OS_NUMBER="${platform#platform:el}"
  elif [ "$OS_ID" = rhel ] || [[ " $like " == *" rhel "* ]]; then
    OS_FAMILY=el
    OS_NUMBER="${OS_NUMBER%%.*}"
  elif [[ " $like " == *" fedora "* ]]; then
    OS_FAMILY=fedora
  elif [ "$OS_ID" = debian ] || [[ " $like " == *" debian "* ]]; then
    OS_FAMILY=debian
  else
    OS_FAMILY=other
  fi
}

curl_wanted() {
  local family="$1" why="curl, which setup downloads with"
  if found curl; then
    return 0
  fi
  case "$family" in
    fedora|el) as_root_first "$why" dnf -y -q install curl ;;
    debian)
      as_root_first "$why" env DEBIAN_FRONTEND=noninteractive apt-get update -qq
      as_root_first "$why" env DEBIAN_FRONTEND=noninteractive apt-get install -y -qq --no-install-recommends curl ca-certificates ;;
    *) die "setup downloads with curl, which is not installed here, and setup installs it only with dnf (the Fedora and RedHat families) or apt (Debian and Ubuntu). Install curl on ${OS_ID:-this computer} yourself, then run npm run setup again." ;;
  esac
}

programs_wanted() {
  local family="$1" program missing=() why
  for program in "${PROGRAMS[@]}"; do
    found "$program" && continue
    [ "$program" = bwrap ] && program=bubblewrap
    missing+=("$program")
  done
  [ "${#missing[@]}" -gt 0 ] || return 0
  why="${PROGRAMS_WHY} (${missing[*]} missing)"
  case "$family" in
    fedora|el) as_root "$why" dnf -y -q --setopt=install_weak_deps=False install "${missing[@]}" ;;
    debian)
      as_root "$why" env DEBIAN_FRONTEND=noninteractive apt-get update -qq
      as_root "$why" env DEBIAN_FRONTEND=noninteractive apt-get install -y -qq --no-install-recommends "${missing[@]}" ;;
    *) die "Setup and the dev stack run ${missing[*]}, and setup installs them only with dnf (the Fedora and RedHat families) or apt (Debian and Ubuntu). Install ${missing[*]} on ${OS_ID:-this computer} yourself, then run npm run setup again." ;;
  esac
}

node_wanted() {
  local dir tool why
  if found node; then
    echo "Node.js $(node -v) is yours already and is left as it is"
    return 0
  fi
  pinned_node_platform >&2 || exit 1
  dir="/usr/local/lib/node-v${NODE_VERSION}-${NODE_PLATFORM}"
  why="Node.js ${NODE_VERSION}, the version Koala pins, into ${dir}"
  downloaded_as_you "$NODE_URL" "$NODE_SHA256" "$STAGE/node.tar.gz" "Node.js ${NODE_VERSION}"
  as_root "$why" tar -xzf "$STAGE/node.tar.gz" -C /usr/local/lib --no-same-owner
  for tool in node npm npx; do
    as_root "$why" ln -sfn "${dir}/bin/${tool}" "/usr/local/bin/${tool}"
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

docker_rpm_wanted() {
  local repo="$1" release="$2" label="$3" why
  why="Docker Engine ${DOCKER_VERSION}, from Docker's own repository for ${label} ${release}, signed by the key Koala pins"
  downloaded_as_you "https://download.docker.com/linux/${repo}/gpg" "$DOCKER_RPM_KEY_SHA256" "$STAGE/koala-docker.asc" "Docker's signing key"
  cat > "$STAGE/koala-docker.repo" <<REPO
[koala-docker]
name=Docker CE for ${label} ${release}, signed by the key Koala pins
baseurl=https://download.docker.com/linux/${repo}/${release}/\$basearch/stable
enabled=1
gpgcheck=1
gpgkey=file://${DOCKER_RPM_KEY}
REPO
  as_root "$why" install -D -m 644 "$STAGE/koala-docker.asc" "$DOCKER_RPM_KEY"
  as_root "$why" install -D -m 644 "$STAGE/koala-docker.repo" "$DOCKER_RPM_REPO"
  as_root "$why" dnf -y -q --setopt=install_weak_deps=False install \
    "docker-ce-${DOCKER_VERSION}" "docker-ce-cli-${DOCKER_VERSION}" containerd.io docker-buildx-plugin docker-compose-plugin
}

docker_apt_wanted() {
  local id="$1" release="$2" codename="$3" why version
  why="Docker Engine ${DOCKER_VERSION}, from Docker's own repository for ${id} ${codename}, signed by the key Koala pins"
  downloaded_as_you "https://download.docker.com/linux/${id}/gpg" "$DOCKER_APT_KEY_SHA256" "$STAGE/koala-docker.asc" "Docker's signing key"
  echo "deb [arch=$(dpkg --print-architecture) signed-by=${DOCKER_APT_KEY}] https://download.docker.com/linux/${id} ${codename} stable" > "$STAGE/koala-docker.list"
  version="5:${DOCKER_VERSION}-1~${id}.${release}~${codename}"
  as_root "$why" install -D -m 644 "$STAGE/koala-docker.asc" "$DOCKER_APT_KEY"
  as_root "$why" install -D -m 644 "$STAGE/koala-docker.list" "$DOCKER_APT_LIST"
  as_root "$why" env DEBIAN_FRONTEND=noninteractive apt-get update -qq
  as_root "$why" env DEBIAN_FRONTEND=noninteractive apt-get install -y -qq \
    "docker-ce=${version}" "docker-ce-cli=${version}" containerd.io docker-buildx-plugin docker-compose-plugin
}

docker_installed_wanted() {
  local family="$1" id="$2" release="$3" codename="$4"
  found docker && return 0
  case "$family:$id" in
    fedora:*) docker_rpm_wanted fedora "$release" Fedora ;;
    el:*) docker_rpm_wanted rhel "$release" "RHEL and its rebuilds" ;;
    debian:ubuntu|debian:debian) docker_apt_wanted "$id" "$release" "$codename" ;;
    *) die "Docker Engine is not installed here, and setup installs it only from Docker's own repositories for the Fedora and RedHat families, Debian and Ubuntu. Install it on ${id} as ${DOCKER_INSTALL_DOCS} says, then run npm run setup again." ;;
  esac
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

vm_package() {
  case "$1:$2" in
    fedora:qemu-system-x86_64) echo qemu-system-x86-core ;;
    el:qemu-system-x86_64) echo qemu-kvm-core ;;
    debian:qemu-system-x86_64) echo qemu-system-x86 ;;
    fedora:qemu-img|el:qemu-img) echo qemu-img ;;
    debian:qemu-img) echo qemu-utils ;;
    *:xorriso) echo xorriso ;;
    fedora:ssh*|el:ssh*) echo openssh-clients ;;
    debian:ssh*) echo openssh-client ;;
  esac
}

vm_packages() {
  local family="$1" tool package packages=()
  shift
  case "$family" in
    fedora|el) packages=(dnf) ;;
    debian) packages=(apt-get) ;;
    *) return 1 ;;
  esac
  for tool in "$@"; do
    package="$(vm_package "$family" "$tool")"
    [[ " ${packages[*]} " == *" ${package} "* ]] || packages+=("$package")
  done
  echo "${packages[*]}"
}

vm_tools_wanted() {
  local family="$1" missing to_install=() tool chosen installer packages why
  missing="$(vm_tools_missing)"
  if [ -z "$missing" ]; then
    echo "QEMU, xorriso and ssh for the VM suites are here already"
    return 0
  fi
  for tool in $missing; do
    [ "$family:$tool" = el:qemu-system-x86_64 ] && [ -x "$QEMU_KVM" ] && continue
    to_install+=("$tool")
  done
  why="QEMU, xorriso and ssh for the VM suites (${missing} missing)"
  if [ "${#to_install[@]}" -gt 0 ]; then
    chosen="$(vm_packages "$family" "${to_install[@]}")" \
      || die "The VM suites need ${missing}, and setup installs them only with dnf (the Fedora and RedHat families) or apt (Debian and Ubuntu). Install them on ${OS_ID:-this computer} yourself, then run npm run setup again."
    read -r installer packages <<< "$chosen"
    if [ "$installer" = dnf ]; then
      as_root "$why" dnf -y -q --setopt=install_weak_deps=False install $packages
    else
      as_root "$why" env DEBIAN_FRONTEND=noninteractive apt-get update -qq
      as_root "$why" env DEBIAN_FRONTEND=noninteractive apt-get install -y -qq --no-install-recommends $packages
    fi
  fi
  if [ "$family" = el ] && [[ " $missing " == *" qemu-system-x86_64 "* ]]; then
    as_root "qemu-system-x86_64 is ${QEMU_KVM} on the RedHat family, where the VM suites call it by its usual name" ln -sfn "$QEMU_KVM" "$QEMU_LINK"
  fi
}

vm_tools_checked() {
  local missing
  missing="$(vm_tools_missing)"
  [ -z "$missing" ] || die "the VM suites' packages are installed but ${missing} is still not on the PATH"
  echo "QEMU, xorriso and ssh for the VM suites are here"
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
  local person
  person="$(id -un)"
  os_read
  root_plan_begun
  curl_wanted "$OS_FAMILY"
  programs_wanted "$OS_FAMILY"
  node_wanted
  docker_engine_checked
  docker_installed_wanted "$OS_FAMILY" "$OS_ID" "$OS_NUMBER" "$OS_CODENAME"
  docker_started_wanted
  docker_group_wanted "$person"
  firewall_wanted
  inotify_wanted
  vm_tools_wanted "$OS_FAMILY"
  kvm_wanted "$person" "$KVM_DEVICE"
  root_plan_carried_out
  vm_tools_checked
}
