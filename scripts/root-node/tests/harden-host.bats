setup() {
  load ../../testing/unit
  under_test "$BATS_TEST_DIRNAME/../harden-host.sh"
  ADMIN_RECORD="$BATS_TEST_TMPDIR/admin-user"
  RESTIC="$BATS_TEST_TMPDIR/restic"
  unset SUDO_USER ADMIN_USER
}

@test "a file already holding what is wanted is left alone, and a changed one written and marked" {
  write_if_changed "$BATS_TEST_TMPDIR/a/b.conf" <<< "x = 1"
  assert_equal "$CHANGED" 1
  write_if_changed "$BATS_TEST_TMPDIR/a/b.conf" <<< "x = 1"
  assert_equal "$CHANGED" 0
  run cat "$BATS_TEST_TMPDIR/a/b.conf"
  assert_output "x = 1"
}

@test "a file that cannot be written stops the run, naming it" {
  install() { return 1; }
  run write_if_changed /nowhere/b.conf <<< "x = 1"
  assert_failure
  assert_output --partial "could not write /nowhere/b.conf: its folder could not be made"
}

@test "restic is fetched for the host's own architecture at its pinned checksum" {
  restic_for x86_64
  assert_equal "$RESTIC_ARCH $RESTIC_SHA256" "amd64 $RESTIC_SHA256_AMD64"
  restic_for aarch64
  assert_equal "$RESTIC_ARCH $RESTIC_SHA256" "arm64 $RESTIC_SHA256_ARM64"
  run restic_for riscv64
  assert_failure
  assert_output --partial "restic is pinned for amd64 and arm64, and this host is riscv64"
}

@test "restic already at its pinned version is not fetched again" {
  printf '#!/bin/sh\necho "restic %s compiled"\n' "$RESTIC_VERSION" > "$RESTIC"
  chmod +x "$RESTIC"
  fetched() { echo "fetched" >> "$BATS_TEST_TMPDIR/fetched"; }
  run restic_pinned
  assert_success
  assert [ ! -f "$BATS_TEST_TMPDIR/fetched" ]
}

@test "a restic download that is not the pinned one is refused and not installed" {
  fetched() { echo "not restic" > "$2"; }
  uname() { echo x86_64; }
  run restic_pinned
  assert_failure
  assert_output --partial "restic's download is not the one Koala pins (its sha256 differs)"
  assert [ ! -f "$RESTIC" ]
}

@test "the admin is the one recorded, else the one who ran sudo" {
  echo alice > "$ADMIN_RECORD"
  SUDO_USER=bob
  admin_named
  assert_equal "$ADMIN $MAKE_ADMIN" "alice 0"
  rm "$ADMIN_RECORD"
  admin_named
  assert_equal "$ADMIN $MAKE_ADMIN" "bob 0"
}

@test "signed in as root itself, an admin user is made, named koala-admin unless named otherwise" {
  SUDO_USER=root
  admin_named
  assert_equal "$ADMIN $MAKE_ADMIN" "koala-admin 1"
  unset SUDO_USER
  ADMIN_USER=ops
  admin_named
  assert_equal "$ADMIN $MAKE_ADMIN" "ops 1"
}

@test "only root hardens the host" {
  id() { echo 1000; }
  run main
  assert_failure
  assert_output --partial "Run as root — this writes kernel, dnf, journald, Docker, SSH and firewall settings."
}
