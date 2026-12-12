setup() {
  load ../../testing/unit
  under_test "$BATS_TEST_DIRNAME/../root-settings.sh"
  ENV="$BATS_TEST_TMPDIR/.env"
  COMPOSE="$BATS_TEST_TMPDIR/compose.env"
  git() { echo 0123456789ab; }
  openssl() { echo "the key"; }
}

@test "a setting already there is kept, and a missing one added and said" {
  printf 'PORT=4000\n' > "$ENV"
  run ensure_root_setting "$ENV" PORT 3001
  assert_output ''
  run ensure_root_setting "$ENV" DATA_DIR /data
  assert_output '  ✓ DATA_DIR set'
  run cat "$ENV"
  assert_output $'PORT=4000\nDATA_DIR=/data'
}

@test "a setting named with no value is filled in its place, like a missing one" {
  printf 'PORT=\nDATA_DIR=/data\n' > "$ENV"
  run ensure_root_setting "$ENV" PORT 3001
  assert_output '  ✓ PORT set'
  run cat "$ENV"
  assert_output $'DATA_DIR=/data\nPORT=3001'
}

@test "root's settings come from its public address, and without one nothing is written" {
  printf 'ROLE=root\n' > "$ENV"
  run ensure_root_settings "$ENV" /opt/nowrinkles "$COMPOSE"
  assert_failure
  assert_output "  ✗ PUBLIC_URL is not set in ${ENV}, so root's other addresses cannot be set from it"
  run cat "$ENV"
  assert_output 'ROLE=root'
}

@test "every setting root needs is added once, from its checkout and its public address" {
  printf 'PUBLIC_URL=https://app.root.example\n' > "$ENV"
  printf 'MAIL_RELAYHOST=[smtp.example]:587\n' > "$COMPOSE"
  ensure_root_settings "$ENV" /opt/nowrinkles "$COMPOSE" > /dev/null
  cp "$ENV" "$BATS_TEST_TMPDIR/first"
  ensure_root_settings "$ENV" /opt/nowrinkles "$COMPOSE" > /dev/null
  run diff "$BATS_TEST_TMPDIR/first" "$ENV"
  assert_success
  run grep -E '^(APP_URL|DATA_DIR|INSTANCE_IMAGE_TAG|MAIL_RELAYHOST|HEALTH_PORT)=' "$ENV"
  assert_output $'APP_URL=https://app.root.example\nDATA_DIR=/opt/nowrinkles/apps/backend/data\nHEALTH_PORT=9466\nINSTANCE_IMAGE_TAG=0123456789ab\nMAIL_RELAYHOST=[smtp.example]:587'
  run grep -c '^METRICS_TOKEN=[0-9a-f]\{64\}$' "$ENV"
  assert_output 1
}

@test "a health port of 0 is moved to where update.sh waits on root's host worker" {
  printf 'PUBLIC_URL=https://app.root.example\nHEALTH_PORT=0\n' > "$ENV"
  run ensure_root_settings "$ENV" /opt/nowrinkles "$COMPOSE"
  assert_line "  ✓ HEALTH_PORT set to 9466, where root's host worker answers /healthz, so update.sh can wait on it"
  run grep '^HEALTH_PORT=' "$ENV"
  assert_output 'HEALTH_PORT=9466'
}

@test "an app signing key is made only when root has none" {
  printf 'PUBLIC_URL=https://app.root.example\nROOT_APP_SIGNING_KEY=kept\n' > "$ENV"
  ensure_root_settings "$ENV" /opt/nowrinkles "$COMPOSE" > /dev/null
  run grep '^ROOT_APP_SIGNING_KEY=' "$ENV"
  assert_output 'ROOT_APP_SIGNING_KEY=kept'
  printf 'PUBLIC_URL=https://app.root.example\n' > "$ENV"
  ensure_root_settings "$ENV" /opt/nowrinkles "$COMPOSE" > /dev/null
  run grep '^ROOT_APP_SIGNING_KEY=' "$ENV"
  assert_output "ROOT_APP_SIGNING_KEY=$(echo 'the key' | base64 -w0)"
}

@test "an empty app signing key is filled, since root never starts without one" {
  printf 'PUBLIC_URL=https://app.root.example\nROOT_APP_SIGNING_KEY=\n' > "$ENV"
  ensure_root_settings "$ENV" /opt/nowrinkles "$COMPOSE" > /dev/null
  run grep '^ROOT_APP_SIGNING_KEY=' "$ENV"
  assert_output "ROOT_APP_SIGNING_KEY=$(echo 'the key' | base64 -w0)"
}
