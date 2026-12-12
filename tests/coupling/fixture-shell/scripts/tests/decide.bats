setup() {
  load ../../../../../scripts/testing/unit
  under_test "$BATS_TEST_DIRNAME/../decide.sh"
  ROOT_URL=http://root
  curl() { echo "sent $*"; }
}

@test "a count over the limit is refused, saying so" {
  run refused_over 5
  assert_failure
  assert_output "refused: 5 is over 3"
}

@test "a count within the limit is sent" {
  run refused_over 2
  assert_success
  assert_output "sent -sS -d 2 http://root/api/counts"
}
