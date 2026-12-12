setup() {
  load ../../testing/unit
  under_test "$BATS_TEST_DIRNAME/../checks.sh"
  npm() { echo "npm $* (${NODE_OPTIONS})"; [ "$*" != "${FAILS:-}" ]; }
}

@test "a release is built, typechecked and linted, with room for the typecheck" {
  run main
  assert_success
  assert_output $'npm run build --silent (--max-old-space-size=4096)\nnpm run typecheck --silent (--max-old-space-size=4096)\nnpm run lint --silent (--max-old-space-size=4096)'
}

@test "a release that does not build goes no further" {
  FAILS="run build --silent"
  run main
  assert_failure
  assert_output 'npm run build --silent (--max-old-space-size=4096)'
}

@test "a release that does not typecheck is not linted" {
  FAILS="run typecheck --silent"
  run main
  assert_failure
  assert_line --index 1 'npm run typecheck --silent (--max-old-space-size=4096)'
  refute_line --partial lint
}
