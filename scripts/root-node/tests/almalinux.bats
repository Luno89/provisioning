setup() {
  load ../../testing/unit
  under_test "$BATS_TEST_DIRNAME/../almalinux.sh"
  release="$BATS_TEST_TMPDIR/os-release"
  getenforce() { echo Enforcing; }
}

@test "AlmaLinux 10 is the system root runs on" {
  printf 'ID=almalinux\nVERSION_ID="10.1"\nPRETTY_NAME="AlmaLinux 10.1 (Heliotrope Lion)"\n' > "$release"
  run main "$release"
  assert_success
  assert_output "AlmaLinux 10.1 (Heliotrope Lion), SELinux enforcing"
}

@test "another system, or another AlmaLinux, is refused, naming it" {
  printf 'ID=almalinux\nVERSION_ID="9.6"\nPRETTY_NAME="AlmaLinux 9.6"\n' > "$release"
  run system_of "$release"
  assert_failure
  assert_output "Root runs on AlmaLinux 10 only, and this is AlmaLinux 9.6: install AlmaLinux 10 on the server and run this again. Nothing was changed."
  printf 'ID=ubuntu\nVERSION_ID="24.04"\n' > "$release"
  run system_of "$release"
  assert_output --partial "and this is ubuntu 24.04:"
  printf '\n' > "$release"
  run system_of "$release"
  assert_output --partial "and this is an unknown system :"
}

@test "a release file that cannot be read is refused rather than guessed" {
  run system_of "$BATS_TEST_TMPDIR/missing"
  assert_failure
  assert_output "${BATS_TEST_TMPDIR}/missing cannot be read, so which system this is is unknown: root runs on AlmaLinux 10 only. Nothing was changed."
}

@test "SELinux not enforcing is refused, saying how to turn it on" {
  getenforce() { echo Permissive; }
  run selinux_enforcing
  assert_failure
  assert_output "SELinux is Permissive, and root runs with it enforcing: set SELINUX=enforcing in /etc/selinux/config, reboot, and run this again. Nothing was changed."
}

@test "run without a release file it says how it is used" {
  run main
  assert_failure
  assert_output --partial "almalinux.sh <the os-release file>"
}
