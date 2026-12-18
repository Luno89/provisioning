setup() {
  load ../testing/unit
  under_test "$BATS_TEST_DIRNAME/../lib/system-setup.sh"
  HERE_TOOLS="$BATS_TEST_TMPDIR/here-tools"
  SUDO_CALLS="$BATS_TEST_TMPDIR/sudo-calls"
  INOTIFY_LIVE="$BATS_TEST_TMPDIR/live-instances"
  OS_RELEASE="$BATS_TEST_TMPDIR/os-release"
  KVM_DEVICE="$BATS_TEST_TMPDIR/kvm"
  GROUPS_OF_SOMEONE="$BATS_TEST_TMPDIR/groups-of-someone"
  touch "$KVM_DEVICE" && chmod 660 "$KVM_DEVICE"
  KVM_GROUP="$(stat -c %G "$KVM_DEVICE")"
  printf 'ID=fedora\nVERSION_ID=44\n' > "$OS_RELEASE"
  echo 8192 > "$INOTIFY_LIVE"
  echo "someone wheel docker ${KVM_GROUP}" > "$GROUPS_OF_SOMEONE"
  printf '%s\n' node docker systemctl firewall-cmd qemu-system-x86_64 qemu-img cloud-localds genisoimage ssh-keygen ssh > "$HERE_TOOLS"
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
    case "$1 $2 $3 $4 $5" in
      'dnf -y -q --setopt=install_weak_deps=False install') printf '%s\n' qemu-system-x86_64 qemu-img cloud-localds genisoimage ssh-keygen ssh >> "$HERE_TOOLS" ;;
    esac
  }
  fetched() { echo "a unit test reached fetched $*; give it a fake in the test" >&2; return 1; }
}

without() {
  local tool
  for tool in "$@"; do grep -vx "$tool" "$HERE_TOOLS" > "$HERE_TOOLS.next" || true; mv "$HERE_TOOLS.next" "$HERE_TOOLS"; done
}

planned() { printf '%s\n' "$output" | sed -n 's/^    sudo //p'; }

ran() { sed -n 's/^-- //p' "$SUDO_CALLS" | sed 's/ *$//'; }

@test "a computer that already has everything setup needs runs nothing as root and never calls sudo" {
  run system_set_up
  assert_success
  assert_output --partial 'Nothing on this computer needs root'
  [ ! -e "$SUDO_CALLS" ]
}

@test "a computer missing only the VM suites' tools asks sudo once and runs exactly the one install as root" {
  without qemu-system-x86_64 qemu-img cloud-localds genisoimage ssh-keygen ssh
  run system_set_up
  assert_success
  [ "$(ran)" = 'dnf -y -q --setopt=install_weak_deps=False install qemu-system-x86-core qemu-img cloud-utils genisoimage openssh-clients' ]
  [ "$(grep -c '^-v ' "$SUDO_CALLS")" = 1 ]
  [ "$(wc -l < "$SUDO_CALLS")" = 2 ]
  [ "$(planned)" = "$(ran)" ]
  assert_output --partial 'QEMU, cloud-localds and ssh for the VM suites are here'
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
  assert_line --index 13 'dnf -y -q --setopt=install_weak_deps=False install qemu-system-x86-core qemu-img cloud-utils genisoimage openssh-clients'
  assert_line --index 14 "usermod -aG ${KVM_GROUP} someone"
  [ "${#lines[@]}" = 15 ]
}

@test "Docker's Fedora repository is written signed by the key Koala pins, for this computer's release" {
  STAGE="$BATS_TEST_TMPDIR/stage" && mkdir -p "$STAGE"
  printf 'a key\n' > "$BATS_TEST_TMPDIR/docker.asc"
  DOCKER_RPM_KEY_SHA256="$(sha256sum < "$BATS_TEST_TMPDIR/docker.asc" | cut -d' ' -f1)"
  fetched() { cp "$BATS_TEST_TMPDIR/docker.asc" "$2"; }
  without docker
  docker_installed_wanted nobara 'rhel centos fedora' 44 ''
  grep -qx 'baseurl=https://download.docker.com/linux/fedora/44/$basearch/stable' "$STAGE/koala-docker.repo"
  grep -qx 'gpgcheck=1' "$STAGE/koala-docker.repo"
  grep -qx 'gpgkey=file:///etc/pki/rpm-gpg/koala-docker.asc' "$STAGE/koala-docker.repo"
}

@test "Docker on Ubuntu comes from Docker's apt repository, signed by the key Koala pins, at the pinned version" {
  STAGE="$BATS_TEST_TMPDIR/stage" && mkdir -p "$STAGE"
  printf 'an apt key\n' > "$BATS_TEST_TMPDIR/docker.asc"
  DOCKER_APT_KEY_SHA256="$(sha256sum < "$BATS_TEST_TMPDIR/docker.asc" | cut -d' ' -f1)"
  fetched() { [ "$1" = https://download.docker.com/linux/ubuntu/gpg ] && cp "$BATS_TEST_TMPDIR/docker.asc" "$2"; }
  dpkg() { [ "$1" = --print-architecture ] && echo amd64; }
  without docker
  docker_installed_wanted ubuntu debian 24.04 noble
  grep -qx 'deb \[arch=amd64 signed-by=/etc/apt/keyrings/koala-docker.asc\] https://download.docker.com/linux/ubuntu noble stable' "$STAGE/koala-docker.list"
  root_plan_shown > "$BATS_TEST_TMPDIR/plan"
  output="$(cat "$BATS_TEST_TMPDIR/plan")"
  run planned
  assert_line --index 0 --regexp '^install -D -m 644 .* /etc/apt/keyrings/koala-docker\.asc$'
  assert_line --index 1 --regexp '^install -D -m 644 .* /etc/apt/sources\.list\.d/koala-docker\.list$'
  assert_line --index 2 'env DEBIAN_FRONTEND=noninteractive apt-get update -qq'
  assert_line --index 3 'env DEBIAN_FRONTEND=noninteractive apt-get install -y -qq docker-ce=5:29.9.0-1~ubuntu.24.04~noble docker-ce-cli=5:29.9.0-1~ubuntu.24.04~noble containerd.io docker-buildx-plugin docker-compose-plugin'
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
  run vm_packages fedora ''
  assert_success
  assert_output 'dnf qemu-system-x86-core qemu-img cloud-utils genisoimage openssh-clients'
  run vm_packages nobara 'rhel centos fedora'
  assert_output 'dnf qemu-system-x86-core qemu-img cloud-utils genisoimage openssh-clients'
}

@test "the VM suites' tools come from Debian's and Ubuntu's packages through apt" {
  run vm_packages ubuntu debian
  assert_success
  assert_output 'apt-get qemu-system-x86 qemu-utils cloud-image-utils genisoimage openssh-client'
  run vm_packages debian ''
  assert_output 'apt-get qemu-system-x86 qemu-utils cloud-image-utils genisoimage openssh-client'
}

@test "the VM suites' tools on Debian and Ubuntu are planned as apt's update then its install" {
  without qemu-img
  vm_tools_wanted ubuntu debian > /dev/null
  output="$(root_plan_shown)"
  run planned
  assert_line --index 0 'env DEBIAN_FRONTEND=noninteractive apt-get update -qq'
  assert_line --index 1 'env DEBIAN_FRONTEND=noninteractive apt-get install -y -qq --no-install-recommends qemu-system-x86 qemu-utils cloud-image-utils genisoimage openssh-client'
  [ "${#lines[@]}" = 2 ]
}

@test "a computer of another family missing the VM suites' tools is refused, naming each tool, installing nothing" {
  printf '%s\n' qemu-img > "$HERE_TOOLS"
  run vm_tools_wanted arch ''
  assert_failure
  assert_output --partial 'qemu-system-x86_64 cloud-localds genisoimage ssh-keygen ssh'
  assert_output --partial 'only with dnf (the Fedora family) or apt (Debian and Ubuntu)'
}

@test "a computer that has every tool the VM suites need installs nothing and says so" {
  run vm_tools_wanted fedora ''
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
