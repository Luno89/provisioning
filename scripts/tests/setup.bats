setup() {
  load ../testing/unit
  under_test "$BATS_TEST_DIRNAME/../setup.sh"
  CALLS="$BATS_TEST_TMPDIR/calls"
  CHECKOUT="$BATS_TEST_TMPDIR/checkout"
  mkdir -p "$CHECKOUT/apps/backend" "$CHECKOUT/packages/cdktf-infra"
  echo 'EXAMPLE=1' > "$CHECKOUT/apps/backend/.env.example"
  KOALA_IN_DOCKER_GROUP=1
  for step in system_set_up docker_as_person dev_tools_set_up bash npm npx git; do
    eval "${step}() { echo \"${step} \$*\" >> \"\$CALLS\"; }"
  done
}

@test "setup's CDKTF step reports to nobody and asks nobody for a newer version" {
  npx() { [ "$1" != cdktf ] || echo "checkpoint off: $(printenv CHECKPOINT_DISABLE), version check off: $(printenv DISABLE_VERSION_CHECK)" > "$BATS_TEST_TMPDIR/told"; }
  run setup_ran "$CHECKOUT"
  assert_success
  run cat "$BATS_TEST_TMPDIR/told"
  assert_output "checkpoint off: 1, version check off: true"
}

@test "setup ends by giving Claude Code its dev tools, once the checkout's packages, hooks and platform keys are there" {
  run setup_ran "$CHECKOUT"
  assert_success
  run cat "$CALLS"
  assert_line --index 0 "docker_as_person ${CHECKOUT}/scripts/setup.sh"
  assert_line --index 1 'bash scripts/setup-binaries.sh'
  assert_line --index 2 'npm ci'
  assert_line --index 3 'npx playwright install chromium'
  assert_line --index 4 'npx cdktf get'
  assert_line --index 5 'git config core.hooksPath .githooks'
  assert_line --index 6 'npm run -s keys -w apps/backend -- --write-env'
  assert_line --index 7 'dev_tools_set_up '
  assert_equal "${#lines[@]}" 8
}
