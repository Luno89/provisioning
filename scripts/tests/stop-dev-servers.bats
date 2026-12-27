setup() {
  load ../testing/unit
  under_test "$BATS_TEST_DIRNAME/../stop-dev-servers.sh"
  STOPPED="$BATS_TEST_TMPDIR/stopped"
  touch "$STOPPED"
  kill() { echo "$*" >> "$STOPPED"; }
  id() { echo 1000; }
  ps() { case "$*" in *' 41') echo ' 1000' ;; *) echo ' 0' ;; esac; }
}

@test "only the person's own servers listening on the ports are stopped" {
  lsof() { case "$*" in *'tcp:3002 '*) printf '41\n42\n' ;; *) return 1 ;; esac; }
  run stop_dev_servers 3002 5173
  assert_success
  assert_equal "$(cat "$STOPPED")" 41
}

@test "a computer without lsof is told so, rather than a server left running being taken for none" {
  type() { [ "$*" != '-P lsof' ]; }
  run stop_dev_servers 3002
  assert_failure
  assert_output 'lsof, which finds a dev server left running on a port, is not installed; npm run setup installs it, then run this again'
  assert_equal "$(cat "$STOPPED")" ""
}
