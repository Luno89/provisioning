setup() {
  load ../../testing/unit
  under_test "$BATS_TEST_DIRNAME/../headscale-key.sh"
  ENV_FILE="$BATS_TEST_TMPDIR/.env"
  LEFT=""
  docker() {
    case "$*" in
      *"apikeys create"*) echo "${MADE:-hskey-api-NEWNEWNEWNEW-newsecret}" ;;
      *"apikeys expire"*) echo "expired $7" >> "$BATS_TEST_TMPDIR/expired"; [ -z "${EXPIRE_FAILS:-}" ] ;;
    esac
  }
  headscale_key_seconds_left() { echo "$LEFT"; }
}

@test "a key is shown only by its prefix" {
  run headscale_key_prefix hskey-api-ABCDEFGHIJKLmore-secret
  assert_output 'hskey-api-ABCDEFGHIJKL-***'
}

@test "root without a key gets one, written to its settings" {
  printf 'ROLE=root\n' > "$ENV_FILE"
  headscale_key_renew "$ENV_FILE"
  assert_equal "$HEADSCALE_KEY_RENEWED" 1
  assert_equal "$HEADSCALE_KEY_RETIRE" ''
  run cat "$ENV_FILE"
  assert_output $'ROLE=root\nHEADSCALE_API_KEY=hskey-api-NEWNEWNEWNEW-newsecret'
}

@test "a key with more than 30 days left is kept" {
  printf 'HEADSCALE_API_KEY=hskey-api-OLDOLDOLDOLD-old\n' > "$ENV_FILE"
  LEFT="4 $((60 * 86400))"
  run headscale_key_renew "$ENV_FILE"
  assert_success
  assert_output "root's Headscale API key has 60 days left"
  run cat "$ENV_FILE"
  assert_output 'HEADSCALE_API_KEY=hskey-api-OLDOLDOLDOLD-old'
}

@test "a key near its end, or one living longer than Koala makes them, is replaced and the old one marked to retire" {
  for left in $((10 * 86400)) $((400 * 86400)); do
    printf 'HEADSCALE_API_KEY=hskey-api-OLDOLDOLDOLD-old\n' > "$ENV_FILE"
    LEFT="4 ${left}"
    HEADSCALE_KEY_RETIRE=""
    headscale_key_renew "$ENV_FILE"
    assert_equal "$HEADSCALE_KEY_RETIRE" 4
    run cat "$ENV_FILE"
    assert_output 'HEADSCALE_API_KEY=hskey-api-NEWNEWNEWNEW-newsecret'
  done
}

@test "a key Headscale no longer knows is replaced, with nothing to retire" {
  printf 'HEADSCALE_API_KEY=hskey-api-GONEGONEGONE-x\n' > "$ENV_FILE"
  headscale_key_renew "$ENV_FILE"
  assert_equal "$HEADSCALE_KEY_RETIRE" ''
  assert_equal "$HEADSCALE_KEY_RENEWED" 1
}

@test "Headscale not listing its keys fails the renewal, and the settings stay" {
  printf 'HEADSCALE_API_KEY=hskey-api-OLDOLDOLDOLD-old\n' > "$ENV_FILE"
  headscale_key_seconds_left() { return 1; }
  run headscale_key_renew "$ENV_FILE"
  assert_failure
  assert_output "Headscale did not list its API keys"
  run cat "$ENV_FILE"
  assert_output 'HEADSCALE_API_KEY=hskey-api-OLDOLDOLDOLD-old'
}

@test "an answer that is not an API key is refused and not written" {
  printf 'ROLE=root\n' > "$ENV_FILE"
  MADE="Error: unauthorized"
  run headscale_key_renew "$ENV_FILE"
  assert_failure
  assert_output "Headscale answered something other than an API key when asked for one"
  run cat "$ENV_FILE"
  assert_output 'ROLE=root'
}

@test "the key root used before is expired once, and nothing is done when there is none" {
  HEADSCALE_KEY_RETIRE=""
  run headscale_key_retire
  assert_success
  assert [ ! -f "$BATS_TEST_TMPDIR/expired" ]
  HEADSCALE_KEY_RETIRE=4
  headscale_key_retire
  assert_equal "$HEADSCALE_KEY_RETIRE" ''
  run cat "$BATS_TEST_TMPDIR/expired"
  assert_output 'expired 4'
}

@test "a key Headscale did not expire is said, naming it" {
  HEADSCALE_KEY_RETIRE=4
  EXPIRE_FAILS=1
  run headscale_key_retire
  assert_failure
  assert_output "Headscale did not expire the API key root used before (id 4)"
}
