setup() {
  load ../testing/unit
  under_test "$BATS_TEST_DIRNAME/../setup-root.sh"
  LIVE="$BATS_TEST_TMPDIR/live-instances"
  CONF="$BATS_TEST_TMPDIR/sysctl.d/99-koala-inotify.conf"
  mkdir -p "$BATS_TEST_TMPDIR/sysctl.d"
  sysctl() {
    case "$1" in
      -n) cat "$LIVE" ;;
      -q) [ "$2" = -w ] && [ "${3%%=*}" = fs.inotify.max_user_instances ] && echo "${3#*=}" > "$LIVE" ;;
      *) echo "the fake sysctl was asked $*" >&2; return 1 ;;
    esac
  }
  apt-get() { echo "a unit test reached apt-get $*; give it a fake in the test" >&2; return 127; }
  usermod() { echo "usermod $*" >> "$BATS_TEST_TMPDIR/usermod-calls"; }
  TOOLS="$BATS_TEST_TMPDIR/tools"
  mkdir -p "$TOOLS"
}

@test "a computer with too few inotify instances for dev's watchers and the test k3s gets 1024, now and at every boot" {
  echo 128 > "$LIVE"
  run inotify_instances_raised "$CONF"
  assert_success
  assert_output --partial 'raised from 128 to 1024'
  [ "$(cat "$LIVE")" = 1024 ]
  [ "$(cat "$CONF")" = 'fs.inotify.max_user_instances = 1024' ]
}

@test "raising inotify instances a second time changes nothing and says so" {
  echo 128 > "$LIVE"
  inotify_instances_raised "$CONF"
  rm "$CONF"
  run inotify_instances_raised "$CONF"
  assert_success
  assert_output --partial 'is 1024 already'
  [ ! -e "$CONF" ]
}

@test "a computer that allows more inotify instances than 1024 is never lowered" {
  echo 8192 > "$LIVE"
  run inotify_instances_raised "$CONF"
  assert_success
  [ "$(cat "$LIVE")" = 8192 ]
  [ ! -e "$CONF" ]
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

@test "a computer of another family missing the VM suites' tools is refused, naming each tool, installing nothing" {
  touch "$TOOLS/qemu-img" && chmod +x "$TOOLS/qemu-img"
  PATH="$TOOLS" run vm_tools_installed arch ''
  assert_failure
  assert_output --partial 'qemu-system-x86_64 cloud-localds genisoimage ssh-keygen ssh'
  assert_output --partial 'only with dnf (the Fedora family) or apt (Debian and Ubuntu)'
}

@test "a computer that has every tool the VM suites need installs nothing and says so" {
  for tool in qemu-system-x86_64 qemu-img cloud-localds genisoimage ssh-keygen ssh; do
    touch "$TOOLS/$tool" && chmod +x "$TOOLS/$tool"
  done
  PATH="$TOOLS" run vm_tools_installed fedora ''
  assert_success
  assert_output --partial 'here already'
}

@test "a /dev/kvm anyone may use asks nothing of the person's groups" {
  touch "$BATS_TEST_TMPDIR/kvm" && chmod 666 "$BATS_TEST_TMPDIR/kvm"
  run kvm_usable someone "$BATS_TEST_TMPDIR/kvm"
  assert_success
  assert_output --partial 'anyone here may use'
  [ ! -e "$BATS_TEST_TMPDIR/usermod-calls" ]
}

@test "a /dev/kvm only its group may use puts the person in that group, once" {
  touch "$BATS_TEST_TMPDIR/kvm" && chmod 660 "$BATS_TEST_TMPDIR/kvm"
  group="$(stat -c %G "$BATS_TEST_TMPDIR/kvm")"
  id() { [ "$1" = -nG ] && [ "$2" = someone ] && cat "$BATS_TEST_TMPDIR/groups-of-someone"; }
  echo "someone wheel" > "$BATS_TEST_TMPDIR/groups-of-someone"
  run kvm_usable someone "$BATS_TEST_TMPDIR/kvm"
  assert_success
  assert_output --partial "someone may use ${BATS_TEST_TMPDIR}/kvm"
  [ "$(cat "$BATS_TEST_TMPDIR/usermod-calls")" = "usermod -aG ${group} someone" ]
  echo "someone wheel ${group}" > "$BATS_TEST_TMPDIR/groups-of-someone"
  run kvm_usable someone "$BATS_TEST_TMPDIR/kvm"
  assert_success
  assert_output --partial 'already'
  [ "$(wc -l < "$BATS_TEST_TMPDIR/usermod-calls")" = 1 ]
}

@test "a computer without /dev/kvm is refused, saying the VM suites need hardware virtualization" {
  run kvm_usable someone "$BATS_TEST_TMPDIR/no-kvm"
  assert_failure
  assert_output --partial 'hardware virtualization'
}
