setup() {
  load ../../testing/unit
  under_test "$BATS_TEST_DIRNAME/../join-mesh.sh"
  SERVER=https://mesh.root.example
  OUT="$BATS_TEST_TMPDIR/out"
  : > "$OUT"
  sleep() { :; }
  JOINED="$BATS_TEST_TMPDIR/joined"
  on_mesh() { [ -f "$JOINED" ]; }
  ERRORS=""
  tailscale_errors() { [ -z "$ERRORS" ] || printf '%s\n' "$ERRORS"; }
}

@test "a certificate or TLS error is final, and anything else is waited out" {
  for error in 'x509: certificate signed by unknown authority' 'remote error: tls: internal error' 'certificate has expired'; do
    run refused_for_good "$error"
    assert_success
  done
  run refused_for_good 'connection refused'
  assert_failure
}

@test "what Tailscale is still trying is said once per error" {
  said_once 'connection refused' 2> "$BATS_TEST_TMPDIR/said"
  said_once 'connection refused' 2>> "$BATS_TEST_TMPDIR/said"
  said_once 'no route to host' 2>> "$BATS_TEST_TMPDIR/said"
  run cat "$BATS_TEST_TMPDIR/said"
  assert_output $'Tailscale is still trying https://mesh.root.example: connection refused\nTailscale is still trying https://mesh.root.example: no route to host'
}

@test "the wait ends once the host has a mesh address" {
  touch "$JOINED"
  run wait_on_mesh
  assert_success
}

@test "a login server whose certificate is refused ends the wait at once, naming why" {
  ERRORS='Received error: fetch control key: x509: certificate signed by unknown authority'
  run wait_on_mesh
  assert_failure
  assert_output "Tailscale cannot join https://mesh.root.example: fetch control key: x509: certificate signed by unknown authority"
}

up_held_then_waited() {
  HELD="$BATS_TEST_TMPDIR/held-up"
  mkfifo "$HELD"
  ( read -r _ < "$HELD"; exit "$1" ) &
  UP=$!
  tailscale_errors() { if [ -p "$HELD" ]; then echo > "$HELD"; rm -f "$HELD"; fi; }
  wait_on_mesh
}

@test "a tailscale up that failed ends the wait with the last thing it said" {
  printf 'starting\nbackend error: invalid key\n' > "$OUT"
  run up_held_then_waited 1
  assert_failure
  assert_output "tailscale up failed: backend error: invalid key"
}

@test "a tailscale up that finished well keeps the wait going until the address comes" {
  on_mesh() { [ -z "$UP" ]; }
  run up_held_then_waited 0
  assert_success
}

@test "it is run with a key, a login server and a hostname" {
  run main https://mesh.root.example
  assert_failure 2
  assert_output "MESH_AUTHKEY=<key> join-mesh.sh <login server> <hostname>"
  run main https://mesh.root.example root
  assert_failure 2
}

@test "joined, it prints the host's mesh address" {
  MESH_AUTHKEY=key
  tailscale() { case "$1" in up) echo "up $*" ;; ip) echo 100.64.0.1 ;; esac; }
  touch "$JOINED"
  run main https://mesh.root.example root
  assert_success
  assert_output 100.64.0.1
}
