setup() {
  load ../testing/unit
  under_test "$BATS_TEST_DIRNAME/../lib/system-setup.sh"
  HERE_TOOLS="$BATS_TEST_TMPDIR/here-tools"
  SUDO_CALLS="$BATS_TEST_TMPDIR/sudo-calls"
  INOTIFY_LIVE="$BATS_TEST_TMPDIR/live-instances"
  OS_RELEASE="$BATS_TEST_TMPDIR/os-release"
  KVM_DEVICE="$BATS_TEST_TMPDIR/kvm"
  QEMU_KVM="$BATS_TEST_TMPDIR/libexec/qemu-kvm"
  GROUPS_OF_SOMEONE="$BATS_TEST_TMPDIR/groups-of-someone"
  touch "$KVM_DEVICE" && chmod 660 "$KVM_DEVICE"
  KVM_GROUP="$(stat -c %G "$KVM_DEVICE")"
  printf 'ID=fedora\nVERSION_ID=44\n' > "$OS_RELEASE"
  echo 8192 > "$INOTIFY_LIVE"
  echo "someone wheel docker ${KVM_GROUP}" > "$GROUPS_OF_SOMEONE"
  printf '%s\n' curl unzip lsof bwrap node docker systemctl firewall-cmd qemu-system-x86_64 qemu-img xorriso ssh-keygen ssh > "$HERE_TOOLS"
  found() { grep -qx "$1" "$HERE_TOOLS"; }
  id() {
    case "$1" in
      -un) echo someone ;;
      -nG) [ "$2" = someone ] && cat "$GROUPS_OF_SOMEONE" ;;
      *) echo "the fake id was asked $*" >&2; return 1 ;;
    esac
  }
  node() { [ "$1" = -v ] && echo v22.23.4; }
  docker() { [ "$1" = --version ] && echo 'Docker version 29.9.0, build 1a2b3c4'; }
  systemctl() { [ "$1" = is-enabled ] || [ "$1" = is-active ]; }
  firewall-cmd() { [ "$*" = '--permanent --zone=trusted --list-sources' ] && echo '10.42.0.0/16'; }
  sudo() {
    echo "$*" >> "$SUDO_CALLS"
    [ "$1" = -- ] || return 0
    shift
    case "$*" in
      'dnf -y -q install curl'|*' apt-get install -y -qq --no-install-recommends curl ca-certificates') echo curl >> "$HERE_TOOLS" ;;
      'dnf -y -q --setopt=install_weak_deps=False install '*) printf '%s\n' qemu-system-x86_64 qemu-img xorriso ssh-keygen ssh >> "$HERE_TOOLS" ;;
    esac
  }
  fetched() { echo "a unit test reached fetched $*; give it a fake in the test" >&2; return 1; }
}

without() {
  local tool
  for tool in "$@"; do grep -vx "$tool" "$HERE_TOOLS" > "$HERE_TOOLS.next" || true; mv "$HERE_TOOLS.next" "$HERE_TOOLS"; done
}

bash_strict() ( set -euo pipefail; "$@" )

planned() { printf '%s\n' "$output" | sed -n 's/^    sudo //p'; }

ran() { sed -n 's/^-- //p' "$SUDO_CALLS" | sed 's/ *$//'; }

@test "a computer that already has everything setup needs runs nothing as root and never calls sudo" {
  run system_set_up
  assert_success
  assert_output --partial 'Nothing on this computer needs root'
  [ ! -e "$SUDO_CALLS" ]
}

@test "a computer missing only the VM suites' tools asks sudo once and runs exactly the one install as root" {
  without qemu-system-x86_64 qemu-img xorriso ssh-keygen ssh
  run system_set_up
  assert_success
  [ "$(ran)" = 'dnf -y -q --setopt=install_weak_deps=False install qemu-system-x86-core qemu-img xorriso openssh-clients' ]
  [ "$(grep -c '^-v ' "$SUDO_CALLS")" = 1 ]
  [ "$(wc -l < "$SUDO_CALLS")" = 2 ]
  [ "$(planned)" = "$(ran)" ]
  assert_output --partial 'QEMU, xorriso and ssh for the VM suites are here'
}

@test "the plan it prints before asking for sudo is exactly what then runs as root, in order" {
  without node docker qemu-img
  echo 128 > "$INOTIFY_LIVE"
  echo "someone wheel" > "$GROUPS_OF_SOMEONE"
  firewall-cmd() { [ "$*" = '--permanent --zone=trusted --list-sources' ]; }
  systemctl() { [ "$1 $2 $3" = 'is-active --quiet firewalld' ]; }
  printf 'a key\n' > "$BATS_TEST_TMPDIR/docker.asc"
  printf 'a tarball\n' > "$BATS_TEST_TMPDIR/node.tar.gz"
  DOCKER_RPM_KEY_SHA256="$(sha256sum < "$BATS_TEST_TMPDIR/docker.asc" | cut -d' ' -f1)"
  NODE_SHA256_LINUX_X64="$(sha256sum < "$BATS_TEST_TMPDIR/node.tar.gz" | cut -d' ' -f1)"
  NODE_SHA256_LINUX_ARM64="$NODE_SHA256_LINUX_X64"
  fetched() {
    case "$1" in
      https://download.docker.com/linux/fedora/gpg) cp "$BATS_TEST_TMPDIR/docker.asc" "$2" ;;
      https://nodejs.org/dist/*) cp "$BATS_TEST_TMPDIR/node.tar.gz" "$2" ;;
      *) return 1 ;;
    esac
  }
  run system_set_up
  assert_success
  [ "$(planned)" = "$(ran)" ]
  [ "$(grep -c '^-v ' "$SUDO_CALLS")" = 1 ]
  run ran
  assert_line --index 0 --regexp '^tar -xzf .*/node\.tar\.gz -C /usr/local/lib --no-same-owner$'
  assert_line --index 1 --regexp '^ln -sfn /usr/local/lib/node-v22\.23\.4-linux-(x64|arm64)/bin/node /usr/local/bin/node$'
  assert_line --index 4 --regexp '^install -D -m 644 .* /etc/pki/rpm-gpg/koala-docker\.asc$'
  assert_line --index 5 --regexp '^install -D -m 644 .* /etc/yum\.repos\.d/koala-docker\.repo$'
  assert_line --index 6 'dnf -y -q --setopt=install_weak_deps=False install docker-ce-29.9.0 docker-ce-cli-29.9.0 containerd.io docker-buildx-plugin docker-compose-plugin'
  assert_line --index 7 'systemctl enable --now docker'
  assert_line --index 8 'usermod -aG docker someone'
  assert_line --index 9 'firewall-cmd --permanent --zone=trusted --add-source=10.42.0.0/16'
  assert_line --index 10 'firewall-cmd --reload'
  assert_line --index 11 --regexp '^install -D -m 644 .* /etc/sysctl\.d/99-koala-inotify\.conf$'
  assert_line --index 12 'sysctl -q -w fs.inotify.max_user_instances=1024'
  assert_line --index 13 'dnf -y -q --setopt=install_weak_deps=False install qemu-img'
  assert_line --index 14 "usermod -aG ${KVM_GROUP} someone"
  [ "${#lines[@]}" = 15 ]
}

@test "a computer without curl gets it installed as root first, in the same plan, and downloads only once it is there" {
  without curl docker
  printf 'a key\n' > "$BATS_TEST_TMPDIR/docker.asc"
  DOCKER_RPM_KEY_SHA256="$(sha256sum < "$BATS_TEST_TMPDIR/docker.asc" | cut -d' ' -f1)"
  fetched() {
    grep -qx curl "$HERE_TOOLS" || { echo "fetched $1 before curl was installed" >&2; return 1; }
    echo "fetched $1" >> "$SUDO_CALLS"
    cp "$BATS_TEST_TMPDIR/docker.asc" "$2"
  }
  run system_set_up
  assert_success
  [ "$(planned)" = "$(ran)" ]
  [ "$(grep -c '^-v ' "$SUDO_CALLS")" = 1 ]
  assert_output --partial 'curl, which setup downloads with'
  assert_output --partial '    you: https://download.docker.com/linux/fedora/gpg'
  run ran
  assert_line --index 0 'dnf -y -q install curl'
  run grep -n -e '^-- dnf -y -q install curl$' -e '^fetched ' "$SUDO_CALLS"
  assert_line --index 0 --regexp '^[0-9]+:-- dnf -y -q install curl$'
  assert_line --index 1 --regexp '^[0-9]+:fetched https://download.docker.com/linux/fedora/gpg$'
}

@test "a Debian or Ubuntu computer without curl gets it and its certificates from apt" {
  printf 'ID=ubuntu\nID_LIKE=debian\nVERSION_ID=24.04\nVERSION_CODENAME=noble\n' > "$OS_RELEASE"
  without curl
  run system_set_up
  assert_success
  run ran
  assert_line --index 0 'env DEBIAN_FRONTEND=noninteractive apt-get update -qq'
  assert_line --index 1 'env DEBIAN_FRONTEND=noninteractive apt-get install -y -qq --no-install-recommends curl ca-certificates'
  [ "${#lines[@]}" = 2 ]
}

@test "a fresh Debian or Ubuntu computer gets unzip, which unpacks Terraform and rclone, and lsof, which finds a dev server left running, from apt" {
  printf 'ID=ubuntu\nID_LIKE=debian\nVERSION_ID=24.04\nVERSION_CODENAME=noble\n' > "$OS_RELEASE"
  without unzip lsof
  run system_set_up
  assert_success
  assert_output --partial 'unzip and lsof, which setup and the dev stack run'
  run ran
  assert_line --index 0 'env DEBIAN_FRONTEND=noninteractive apt-get update -qq'
  assert_line --index 1 'env DEBIAN_FRONTEND=noninteractive apt-get install -y -qq --no-install-recommends unzip lsof'
  [ "${#lines[@]}" = 2 ]
}

@test "a Fedora or RedHat-family computer missing only lsof gets only lsof, from dnf" {
  without lsof
  run system_set_up
  assert_success
  [ "$(ran)" = 'dnf -y -q --setopt=install_weak_deps=False install lsof' ]
}

@test "a computer without bubblewrap, which coding agents run inside, gets its distribution's own package of it" {
  without bwrap
  run system_set_up
  assert_success
  assert_output --partial 'bubblewrap, which coding agents run inside'
  [ "$(ran)" = 'dnf -y -q --setopt=install_weak_deps=False install bubblewrap' ]
}

@test "a computer of another family without unzip is refused, naming it, before anything runs as root" {
  printf 'ID=arch\n' > "$OS_RELEASE"
  without unzip
  run system_set_up
  assert_failure
  assert_output --partial 'Install unzip on arch yourself'
  [ ! -e "$SUDO_CALLS" ]
}

@test "letting go of sudo goes on when what kept it had already ended" {
  set -e
  true &
  SUDO_KEEPER=$!
  wait "$SUDO_KEEPER"
  sudo_kept_no_longer
  [ -z "$SUDO_KEEPER" ]
}

@test "a command that fails as root is named with why even when what kept sudo had already ended" {
  without qemu-img
  sudo_asked() { true & SUDO_KEEPER=$!; wait "$SUDO_KEEPER"; }
  sudo() { return 1; }
  run bash_strict system_set_up
  assert_failure
  assert_output --partial 'failed, so this did not finish: QEMU, xorriso and ssh for the VM suites (qemu-img missing)'
}

@test "a RedHat-family computer without curl gets it from dnf" {
  printf 'ID="almalinux"\nID_LIKE="rhel centos fedora"\nVERSION_ID="10.3"\nPLATFORM_ID="platform:el10"\n' > "$OS_RELEASE"
  without curl
  run system_set_up
  assert_success
  [ "$(ran)" = 'dnf -y -q install curl' ]
}

@test "a computer of another family without curl is refused, naming it, before anything runs as root" {
  printf 'ID=arch\n' > "$OS_RELEASE"
  without curl
  run system_set_up
  assert_failure
  assert_output --partial 'setup downloads with curl, which is not installed here'
  [ ! -e "$SUDO_CALLS" ]
}

@test "the family is read from the platform os-release names, so Nobara is Fedora and AlmaLinux is RedHat though both say they are like rhel, centos and fedora" {
  printf 'ID=fedora\nVERSION_ID=44\n' > "$OS_RELEASE"
  os_read
  [ "$OS_FAMILY $OS_ID $OS_NUMBER" = 'fedora fedora 44' ]
  printf 'ID="rhel"\nID_LIKE="fedora"\nVERSION_ID="9.4"\n' > "$OS_RELEASE"
  os_read
  [ "$OS_FAMILY $OS_ID $OS_NUMBER" = 'el rhel 9' ]
  printf 'ID=nobara\nID_LIKE="rhel centos fedora"\nVERSION_ID=44\nPLATFORM_ID="platform:f44"\n' > "$OS_RELEASE"
  os_read
  [ "$OS_FAMILY $OS_ID $OS_NUMBER" = 'fedora nobara 44' ]
  printf 'ID="almalinux"\nID_LIKE="rhel centos fedora"\nVERSION_ID="10.3"\nPLATFORM_ID="platform:el10"\n' > "$OS_RELEASE"
  os_read
  [ "$OS_FAMILY $OS_ID $OS_NUMBER" = 'el almalinux 10' ]
  printf 'ID="rocky"\nID_LIKE="rhel centos fedora"\nVERSION_ID="9.6"\nPLATFORM_ID="platform:el9"\n' > "$OS_RELEASE"
  os_read
  [ "$OS_FAMILY $OS_ID $OS_NUMBER" = 'el rocky 9' ]
  printf 'ID=debian\nVERSION_ID="13"\nVERSION_CODENAME=trixie\n' > "$OS_RELEASE"
  os_read
  [ "$OS_FAMILY $OS_ID $OS_NUMBER $OS_CODENAME" = 'debian debian 13 trixie' ]
  printf 'ID=linuxmint\nID_LIKE="ubuntu debian"\nVERSION_ID="22"\n' > "$OS_RELEASE"
  os_read
  [ "$OS_FAMILY $OS_ID" = 'debian linuxmint' ]
  printf 'ID=arch\n' > "$OS_RELEASE"
  os_read
  [ "$OS_FAMILY" = other ]
}

@test "Docker's Fedora repository is written signed by the key Koala pins, for this computer's release" {
  STAGE="$BATS_TEST_TMPDIR/stage" && mkdir -p "$STAGE"
  without docker
  docker_installed_wanted fedora nobara 44 ''
  grep -qx 'baseurl=https://download.docker.com/linux/fedora/44/$basearch/stable' "$STAGE/koala-docker.repo"
  grep -qx 'gpgcheck=1' "$STAGE/koala-docker.repo"
  grep -qx 'gpgkey=file:///etc/pki/rpm-gpg/koala-docker.asc' "$STAGE/koala-docker.repo"
  output="$(root_plan_shown)"
  assert_output --partial '    you: https://download.docker.com/linux/fedora/gpg'
}

@test "Docker on the RedHat family comes from Docker's RHEL repository for its major release, signed by the same pinned key" {
  STAGE="$BATS_TEST_TMPDIR/stage" && mkdir -p "$STAGE"
  without docker
  docker_installed_wanted el almalinux 10 ''
  grep -qx 'baseurl=https://download.docker.com/linux/rhel/10/$basearch/stable' "$STAGE/koala-docker.repo"
  grep -qx 'gpgkey=file:///etc/pki/rpm-gpg/koala-docker.asc' "$STAGE/koala-docker.repo"
  output="$(root_plan_shown)"
  assert_output --partial '    you: https://download.docker.com/linux/rhel/gpg'
  run planned
  assert_line --index 2 'dnf -y -q --setopt=install_weak_deps=False install docker-ce-29.9.0 docker-ce-cli-29.9.0 containerd.io docker-buildx-plugin docker-compose-plugin'
}

@test "Docker on Ubuntu comes from Docker's apt repository, signed by the key Koala pins, at the pinned version" {
  STAGE="$BATS_TEST_TMPDIR/stage" && mkdir -p "$STAGE"
  dpkg() { [ "$1" = --print-architecture ] && echo amd64; }
  without docker
  docker_installed_wanted debian ubuntu 24.04 noble
  grep -qx 'deb \[arch=amd64 signed-by=/etc/apt/keyrings/koala-docker.asc\] https://download.docker.com/linux/ubuntu noble stable' "$STAGE/koala-docker.list"
  output="$(root_plan_shown)"
  assert_output --partial '    you: https://download.docker.com/linux/ubuntu/gpg'
  run planned
  assert_line --index 0 --regexp '^install -D -m 644 .* /etc/apt/keyrings/koala-docker\.asc$'
  assert_line --index 1 --regexp '^install -D -m 644 .* /etc/apt/sources\.list\.d/koala-docker\.list$'
  assert_line --index 2 'env DEBIAN_FRONTEND=noninteractive apt-get update -qq'
  assert_line --index 3 'env DEBIAN_FRONTEND=noninteractive apt-get install -y -qq docker-ce=5:29.9.0-1~ubuntu.24.04~noble docker-ce-cli=5:29.9.0-1~ubuntu.24.04~noble containerd.io docker-buildx-plugin docker-compose-plugin'
}

@test "Docker on Debian comes from Docker's Debian repository at the pinned version for its release" {
  STAGE="$BATS_TEST_TMPDIR/stage" && mkdir -p "$STAGE"
  dpkg() { [ "$1" = --print-architecture ] && echo amd64; }
  without docker
  docker_installed_wanted debian debian 13 trixie
  grep -qx 'deb \[arch=amd64 signed-by=/etc/apt/keyrings/koala-docker.asc\] https://download.docker.com/linux/debian trixie stable' "$STAGE/koala-docker.list"
  output="$(root_plan_shown)"
  run planned
  assert_line --index 3 'env DEBIAN_FRONTEND=noninteractive apt-get install -y -qq docker-ce=5:29.9.0-1~debian.13~trixie docker-ce-cli=5:29.9.0-1~debian.13~trixie containerd.io docker-buildx-plugin docker-compose-plugin'
}

@test "a Docker signing key that is not the one Koala pins is refused before anything runs as root" {
  DOCKER_RPM_KEY_SHA256=0000000000000000000000000000000000000000000000000000000000000000
  fetched() { printf 'someone else\n' > "$2"; }
  without docker
  run system_set_up
  assert_failure
  assert_output --partial "is not the one Koala pins"
  [ ! -e "$SUDO_CALLS" ]
}

@test "Docker on a distribution Docker's repositories do not name is refused, saying how to go on, before anything runs as root" {
  printf 'ID=linuxmint\nID_LIKE="ubuntu debian"\nVERSION_ID=22\n' > "$OS_RELEASE"
  without docker
  run system_set_up
  assert_failure
  assert_output --partial 'https://docs.docker.com/engine/install/'
  [ ! -e "$SUDO_CALLS" ]
}

@test "sudo refusing leaves the person told that nothing ran" {
  without qemu-img
  sudo() { echo "$*" >> "$SUDO_CALLS"; [ "$1" != -v ]; }
  run system_set_up
  assert_failure
  assert_output --partial 'nothing was run as root'
  [ "$(ran)" = '' ]
}

@test "a docker command that is not Docker Engine is refused before anything runs as root" {
  docker() { [ "$1" = --version ] && echo 'podman version 5.6.0'; }
  rpm() { [ "$*" = '-q podman-docker' ]; }
  found() { [ "$1" = rpm ] || grep -qx "$1" "$HERE_TOOLS"; }
  without qemu-img
  run system_set_up
  assert_failure
  assert_output --partial 'not Docker Engine'
  assert_output --partial 'sudo dnf remove podman-docker'
  [ ! -e "$SUDO_CALLS" ]
}

@test "a computer with too few inotify instances for dev's watchers and the test k3s gets 1024 written for every boot and set now" {
  STAGE="$BATS_TEST_TMPDIR/stage" && mkdir -p "$STAGE"
  echo 128 > "$INOTIFY_LIVE"
  inotify_wanted > "$BATS_TEST_TMPDIR/said"
  [ "$(cat "$STAGE/99-koala-inotify.conf")" = 'fs.inotify.max_user_instances = 1024' ]
  output="$(root_plan_shown)"
  assert_output --partial 'raised from 128 to 1024'
  run planned
  assert_line --index 0 "install -D -m 644 ${STAGE}/99-koala-inotify.conf /etc/sysctl.d/99-koala-inotify.conf"
  assert_line --index 1 'sysctl -q -w fs.inotify.max_user_instances=1024'
}

@test "a computer that has 1024 inotify instances already plans nothing for them and says so" {
  echo 1024 > "$INOTIFY_LIVE"
  run inotify_wanted
  assert_success
  assert_output --partial 'is 1024 already'
  [ "${#ROOT_COMMANDS[@]}" = 0 ]
}

@test "a computer that allows more inotify instances than 1024 is never lowered" {
  echo 8192 > "$INOTIFY_LIVE"
  inotify_wanted
  [ "${#ROOT_COMMANDS[@]}" = 0 ]
}

@test "the VM suites' tools come from the Fedora family's packages through dnf, Nobara's included" {
  run vm_packages fedora qemu-system-x86_64 qemu-img xorriso ssh-keygen ssh
  assert_success
  assert_output 'dnf qemu-system-x86-core qemu-img xorriso openssh-clients'
}

@test "the VM suites' tools come from the RedHat family's own packages through dnf, no extra repository needed" {
  run vm_packages el qemu-system-x86_64 qemu-img xorriso ssh-keygen ssh
  assert_success
  assert_output 'dnf qemu-kvm-core qemu-img xorriso openssh-clients'
}

@test "the VM suites' tools come from Debian's and Ubuntu's packages through apt" {
  run vm_packages debian qemu-system-x86_64 qemu-img xorriso ssh-keygen ssh
  assert_success
  assert_output 'apt-get qemu-system-x86 qemu-utils xorriso openssh-client'
}

@test "only the packages of the tools that are missing are installed" {
  run vm_packages fedora xorriso ssh
  assert_output 'dnf xorriso openssh-clients'
}

@test "the VM suites' tools on Debian and Ubuntu are planned as apt's update then its install" {
  without qemu-img
  vm_tools_wanted debian > /dev/null
  output="$(root_plan_shown)"
  run planned
  assert_line --index 0 'env DEBIAN_FRONTEND=noninteractive apt-get update -qq'
  assert_line --index 1 'env DEBIAN_FRONTEND=noninteractive apt-get install -y -qq --no-install-recommends qemu-utils'
  [ "${#lines[@]}" = 2 ]
}

@test "on the RedHat family QEMU is qemu-kvm, so qemu-system-x86_64 is linked to it once it is installed" {
  without qemu-system-x86_64 qemu-img
  vm_tools_wanted el > /dev/null
  output="$(root_plan_shown)"
  assert_output --partial "qemu-system-x86_64 is ${QEMU_KVM} on the RedHat family"
  run planned
  assert_line --index 0 'dnf -y -q --setopt=install_weak_deps=False install qemu-kvm-core qemu-img'
  assert_line --index 1 "ln -sfn ${QEMU_KVM} /usr/local/bin/qemu-system-x86_64"
  [ "${#lines[@]}" = 2 ]
}

@test "on the RedHat family with qemu-kvm installed already, only the link is made" {
  mkdir -p "$(dirname "$QEMU_KVM")" && touch "$QEMU_KVM" && chmod +x "$QEMU_KVM"
  without qemu-system-x86_64
  vm_tools_wanted el > /dev/null
  output="$(root_plan_shown)"
  run planned
  assert_output "ln -sfn ${QEMU_KVM} /usr/local/bin/qemu-system-x86_64"
}

@test "a computer of another family missing the VM suites' tools is refused, naming each tool, installing nothing" {
  printf '%s\n' qemu-img > "$HERE_TOOLS"
  run vm_tools_wanted other
  assert_failure
  assert_output --partial 'qemu-system-x86_64 xorriso ssh-keygen ssh'
  assert_output --partial 'only with dnf (the Fedora and RedHat families) or apt (Debian and Ubuntu)'
}

@test "a computer that has every tool the VM suites need installs nothing and says so" {
  run vm_tools_wanted fedora
  assert_success
  assert_output --partial 'here already'
  [ "${#ROOT_COMMANDS[@]}" = 0 ]
}

@test "VM tools still missing after their install stop setup, naming them" {
  without qemu-img
  run vm_tools_checked
  assert_failure
  assert_output --partial 'qemu-img is still not on the PATH'
}

@test "a /dev/kvm anyone may use asks nothing of the person's groups" {
  chmod 666 "$KVM_DEVICE"
  echo "someone wheel" > "$GROUPS_OF_SOMEONE"
  run kvm_wanted someone "$KVM_DEVICE"
  assert_success
  assert_output --partial 'anyone here may use'
  [ "${#ROOT_COMMANDS[@]}" = 0 ]
}

@test "a /dev/kvm only its group may use plans putting the person in that group, and only while they are not" {
  echo "someone wheel" > "$GROUPS_OF_SOMEONE"
  kvm_wanted someone "$KVM_DEVICE"
  output="$(root_plan_shown)"
  assert_output --partial "you may use ${KVM_DEVICE} (group ${KVM_GROUP}), from your next login"
  run planned
  assert_output "usermod -aG ${KVM_GROUP} someone"
  ROOT_COMMANDS=()
  echo "someone wheel ${KVM_GROUP}" > "$GROUPS_OF_SOMEONE"
  run kvm_wanted someone "$KVM_DEVICE"
  assert_success
  assert_output --partial 'already'
  [ "${#ROOT_COMMANDS[@]}" = 0 ]
}

@test "a computer without /dev/kvm is refused, saying the VM suites need hardware virtualization" {
  run kvm_wanted someone "$BATS_TEST_TMPDIR/no-kvm"
  assert_failure
  assert_output --partial 'hardware virtualization'
}
