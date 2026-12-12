setup() {
  load ../../testing/unit
  under_test "$BATS_TEST_DIRNAME/../root-telemetry.sh"
  ENV="$BATS_TEST_TMPDIR/.env"
  LISTENING=""
  ss() { local port="${2#*:}"; port="${port% )}"; local entry; for entry in $LISTENING; do [ "${entry%%=*}" = "$port" ] && echo "LISTEN 0 4096 ${entry#*=} 0.0.0.0:*"; done; return 0; }
}

@test "a setting is replaced where it is, else added, and read back as its last value" {
  printf 'A=1\nB=2\n' > "$ENV"
  put A 3 "$ENV"
  put C 4 "$ENV"
  run cat "$ENV"
  assert_output $'A=3\nB=2\nC=4'
  run setting C "$ENV"
  assert_output 4
  run setting D "$ENV"
  assert_success
  assert_output ''
}

@test "an exporter's password is made once, kept as 48 hex digits, and the file readable by root alone" {
  printf 'MONGO_EXPORTER_PASSWORD=short\n' > "$ENV"
  openssl() { echo 0123456789abcdef0123456789abcdef0123456789abcdef; }
  run kept_secret MONGO_EXPORTER_PASSWORD "$ENV"
  assert_output 0123456789abcdef0123456789abcdef0123456789abcdef
  openssl() { echo ffffffffffffffffffffffffffffffffffffffffffffffff; }
  run kept_secret MONGO_EXPORTER_PASSWORD "$ENV"
  assert_output 0123456789abcdef0123456789abcdef0123456789abcdef
  run stat -c %a "$ENV"
  assert_output 600
}

@test "Mongo's monitoring user is made only on its primary, and a refusal is said without its passwords" {
  docker() { echo "KOALA-MONITOR-READY"; }
  run mongo_monitor mongo rootpw monpw
  assert_success
  docker() { echo "KOALA-NOT-PRIMARY"; return 3; }
  run mongo_monitor mongo rootpw monpw
  assert_failure
  assert_output --partial "Mongo is not its replica set's primary yet"
  docker() { printf 'auth with rootpw\nMongoServerError: not authorized\n'; return 1; }
  run mongo_monitor mongo rootpw monpw
  assert_failure
  assert_output --partial "Mongo refused to make its monitoring user: MongoServerError: not authorized"
  refute_output --partial rootpw
}

@test "Postgres refusing the monitoring role stops the step, naming the role" {
  docker() { return 1; }
  run postgres_monitor postgres pw
  assert_failure
  assert_output --partial "Temporal's Postgres refused to make its monitoring role koala_metrics"
}

@test "every metrics port answers on loopback only" {
  LISTENING="4318=127.0.0.1:4318 9090=127.0.0.1:9090"
  run loopback_only
  assert_success
  LISTENING="4318=127.0.0.1:4318 9216=0.0.0.0:9216"
  run loopback_only
  assert_failure
  assert_output --partial "port 9216 is listening beyond 127.0.0.1 (0.0.0.0:9216); every metrics port on root answers on loopback only"
}

@test "a collector that cannot roll out stops the step with what to check" {
  KUBECTL=kube
  kube() { case "$*" in *rollout*) echo "error: deployment exceeded its progress deadline"; return 1 ;; esac; }
  run collector_address
  assert_failure
  assert_output --partial "the cluster's collector cannot roll out: error: deployment exceeded its progress deadline"
}

@test "the collector's address is its service's cluster address once it rolled out" {
  KUBECTL=kube
  kube() { case "$*" in *"get svc"*) echo 10.43.0.9 ;; esac; }
  run collector_address
  assert_success
  assert_line 10.43.0.9
}

@test "only root sets up root's telemetry" {
  id() { echo 1000; }
  run main
  assert_failure
  assert_output --partial "Run as root: this writes root's env files and starts its containers."
}
