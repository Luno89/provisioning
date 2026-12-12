setup() {
  load ../testing/unit
  under_test "$BATS_TEST_DIRNAME/../dev-logs.sh"
  DEV_ROOT="$BATS_TEST_TMPDIR"
}

@test "dev's logs are written under tests/.dev/logs, apart from the folder that holds root's keys and settings" {
  run dev_logs "$DEV_ROOT"
  assert_success
  assert_output "$DEV_ROOT/tests/.dev/logs"
  [ -d "$DEV_ROOT/tests/.dev/logs" ]
}

@test "dev's logs folder is one git leaves out" {
  run git -C "$BATS_TEST_DIRNAME/../.." check-ignore -q tests/.dev/logs/first-start.log
  assert_success
}

@test "a reset clears dev's logs and leaves what is beside them" {
  dir="$(dev_logs "$DEV_ROOT")"
  echo started > "$dir/first-start.log"
  echo kept > "$DEV_ROOT/tests/kept"
  run dev_logs_clear "$DEV_ROOT"
  assert_success
  [ ! -e "$DEV_ROOT/tests/.dev/logs" ]
  [ -f "$DEV_ROOT/tests/kept" ]
}
