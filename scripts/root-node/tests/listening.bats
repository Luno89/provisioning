setup() {
  load ../../testing/unit
  under_test "$BATS_TEST_DIRNAME/../listening.sh"
  LISTENING=""
  listening_on() {
    local entry
    for entry in $LISTENING; do [ "${entry%%=*}" = "$1" ] && echo "${entry#*=}"; done
    return 0
  }
}

@test "root's own services on loopback and the registry on the mesh address pass" {
  LISTENING="27017=127.0.0.1:27017 7233=127.0.0.1:7233 5001=100.64.0.1:5001"
  run listens_privately 100.64.0.1
  assert_success
  assert_output ''
}

@test "a private port open beyond loopback is refused, naming it and where it listens" {
  LISTENING="27017=0.0.0.0:27017"
  run listens_privately 100.64.0.1
  assert_failure
  assert_output "port 27017 is listening beyond 127.0.0.1 (0.0.0.0:27017); root's own services answer on loopback only"
}

@test "the registry listening beyond the mesh address is refused" {
  LISTENING="5001=0.0.0.0:5001"
  run listens_privately 100.64.0.1
  assert_failure
  assert_output "port 5001 is listening beyond root's mesh address 100.64.0.1 (0.0.0.0:5001); machines read root's registry over the mesh only"
}

@test "a port nothing listens on passes" {
  run listens_privately 100.64.0.1
  assert_success
}

@test "what listens on a port is read from ss's local addresses" {
  unset -f listening_on
  source "$BATS_TEST_DIRNAME/../listening.sh"
  ss() { echo "ss $*" > "$BATS_TEST_TMPDIR/asked"; printf 'LISTEN 0 4096 127.0.0.1:27017 0.0.0.0:*\n'; }
  run listening_on 27017
  assert_output 127.0.0.1:27017
  run cat "$BATS_TEST_TMPDIR/asked"
  assert_output 'ss -ltnH ( sport = :27017 )'
}
