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

@test "dev's compose settings tell Headscale to relay by itself, so dev needs no internet, once, also where dev ran before they did" {
  printf 'MONGO_ROOT_PASSWORD=kept\n' > "$DEV_ROOT/.env"
  run dev_compose_env "$DEV_ROOT"
  assert_success
  run dev_compose_env "$DEV_ROOT"
  assert_success
  run grep -c '^HEADSCALE_DERP_SERVER_ENABLED=true$' "$DEV_ROOT/.env"
  assert_output 1
  run grep -c '^HEADSCALE_DERP_URLS=" "$' "$DEV_ROOT/.env"
  assert_output 1
  run grep '^HEADSCALE_DERP_SERVER_IPV4=' "$DEV_ROOT/.env"
  assert_output 'HEADSCALE_DERP_SERVER_IPV4=127.0.0.1'
}

@test "dev's compose services are removed through Koala's one container removal, from the checkout, each file named" {
  npx() { echo "$PWD npx $*" >> "$BATS_TEST_TMPDIR/calls"; }
  run dev_compose_remove "$DEV_ROOT" "$DEV_ROOT/docker-compose.temporal.yml" "$DEV_ROOT/docker-compose.headscale.yml"
  assert_success
  run cat "$BATS_TEST_TMPDIR/calls"
  assert_output "$DEV_ROOT npx tsx scripts/compose-remove.ts $DEV_ROOT/docker-compose.temporal.yml $DEV_ROOT/docker-compose.headscale.yml"
}

@test "dev's reset empties root's Temporal, Headscale and Mailpit, so the next start has no workflows, mesh nodes or mail of the last" {
  npx() { echo "$PWD npx $*" >> "$BATS_TEST_TMPDIR/calls"; }
  run dev_compose_empty "$DEV_ROOT"
  assert_success
  run cat "$BATS_TEST_TMPDIR/calls"
  assert_output "$DEV_ROOT npx tsx scripts/compose-remove.ts $DEV_ROOT/docker-compose.temporal.yml $DEV_ROOT/docker-compose.headscale.yml $DEV_ROOT/docker-compose.mailpit.yml"
}

@test "a removal of dev's compose services that fails fails the reset" {
  npx() { echo "docker could not say whether dev-temporal-1 is there" >&2; return 1; }
  run dev_compose_remove "$DEV_ROOT" "$DEV_ROOT/docker-compose.temporal.yml"
  assert_failure
  assert_output --partial "docker could not say whether dev-temporal-1 is there"
}

@test "the admin's password of dev's compose settings is made first when dev never ran" {
  run dev_mongo_password "$DEV_ROOT"
  assert_success
  refute_output ''
  run grep -c '^MONGO_ROOT_PASSWORD=' "$DEV_ROOT/.env"
  assert_output 1
}
