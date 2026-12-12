setup() {
  load ../testing/unit
  under_test "$BATS_TEST_DIRNAME/../dev-compose.sh"
  DEV_ROOT="$BATS_TEST_TMPDIR"
}

@test "dev's compose settings name the Mongo admin's password once, readable only by the person" {
  run dev_compose_env "$DEV_ROOT"
  assert_success
  run grep -c '^MONGO_ROOT_PASSWORD=' "$DEV_ROOT/.env"
  assert_output 1
  run dev_compose_env "$DEV_ROOT"
  run grep -c '^MONGO_ROOT_PASSWORD=' "$DEV_ROOT/.env"
  assert_output 1
  run stat -c %a "$DEV_ROOT/.env"
  assert_output 600
}

@test "a password dev's compose settings already name is kept, and is the one the admin signs in with" {
  printf 'OTHER=1\nMONGO_ROOT_PASSWORD=kept\n' > "$DEV_ROOT/.env"
  run dev_compose_env "$DEV_ROOT"
  run dev_mongo_password "$DEV_ROOT"
  assert_output kept
}

@test "the admin's password of dev's compose settings is made first when dev never ran" {
  run dev_mongo_password "$DEV_ROOT"
  assert_success
  refute_output ''
  run grep -c '^MONGO_ROOT_PASSWORD=' "$DEV_ROOT/.env"
  assert_output 1
}
