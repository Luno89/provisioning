setup() {
  load ../../testing/unit
  under_test "$BATS_TEST_DIRNAME/../lab.sh"
}

@test "a lab's domain is one nothing public resolves" {
  for domain in internal koala.internal localhost dev.localhost; do
    run lab_domain "$domain"
    assert_success
  done
  for domain in nowrinkles.dev internal.dev koala.internal.example ''; do
    run lab_domain "$domain"
    assert_failure
  done
}

@test "a root is a lab only when its settings say internal certificates" {
  run lab_of internal koala.internal
  assert_success
  assert_output 1
  run lab_of acme koala.internal
  assert_output 0
  run lab_of '' nowrinkles.dev
  assert_output 0
}

@test "lab settings left on a real domain are refused, saying what to set" {
  run lab_of internal nowrinkles.dev
  assert_failure
  assert_output --partial "This root's settings say CERTIFICATES=internal, a lab, but DOMAIN is nowrinkles.dev, a real domain."
  assert_output --partial "Nothing was changed."
  run lab_of internal ''
  assert_failure
  assert_output --partial "but DOMAIN is not set, a real domain."
}

@test "run, it says whether root is a lab from the two settings it is given" {
  run main internal koala.internal
  assert_success
  assert_output 1
  run main
  assert_success
  assert_output 0
}
