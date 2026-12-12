setup() {
  load ../../testing/unit
  KOALA_ETC="$BATS_TEST_TMPDIR/etc"
  under_test "$BATS_TEST_DIRNAME/../ssh-over-mesh.sh"
  id() { echo 0; }
  firewall-cmd() { echo "firewall-cmd $*" >> "$BATS_TEST_TMPDIR/firewall"; }
  tailscale() { echo 100.64.0.9; }
  ss() { printf '0 0 100.64.0.9:22 100.64.0.2:51000\n'; }
  install() { mkdir -p "${!#}"; }
}

@test "only root changes the firewall" {
  id() { echo 1000; }
  run main
  assert_failure
  assert_output --partial "Run as root: this changes the firewall."
}

@test "SSH is closed to the internet only from a session that arrived over the mesh, and the closing is recorded" {
  run main
  assert_success
  assert_output --partial "SSH answers only over the mesh, at 100.64.0.9"
  run cat "$BATS_TEST_TMPDIR/firewall"
  assert_output $'firewall-cmd --permanent --zone=koala-mesh --add-service=ssh\nfirewall-cmd --permanent --zone=public --remove-service=ssh\nfirewall-cmd --reload'
  assert [ -s "$KOALA_ETC/ssh-over-mesh" ]
}

@test "a host off its mesh keeps SSH open to the internet" {
  tailscale() { return 1; }
  run main
  assert_failure
  assert_output --partial "this host is not on its mesh, so closing SSH to the internet would leave only the provider's console"
  assert [ ! -f "$BATS_TEST_TMPDIR/firewall" ]
}

@test "without a session over the mesh SSH stays open, and the operator is told how to make one" {
  ss() { printf '0 0 203.0.113.5:22 198.51.100.7:51000\n'; }
  run main
  assert_failure
  assert_output --partial "no SSH session arrives over the mesh (at 100.64.0.9). Put your computer on the mesh with admin-machine.sh"
  assert [ ! -f "$BATS_TEST_TMPDIR/firewall" ]
  assert [ ! -f "$KOALA_ETC/ssh-over-mesh" ]
}

@test "--public opens SSH to the internet again and forgets the record" {
  mkdir -p "$KOALA_ETC"
  date > "$KOALA_ETC/ssh-over-mesh"
  run main --public
  assert_success
  assert_output --partial "SSH answers from the internet again"
  run cat "$BATS_TEST_TMPDIR/firewall"
  assert_output $'firewall-cmd --permanent --zone=public --add-service=ssh\nfirewall-cmd --reload'
  assert [ ! -f "$KOALA_ETC/ssh-over-mesh" ]
}
