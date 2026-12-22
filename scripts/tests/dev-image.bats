setup() {
  load ../testing/unit
  under_test "$BATS_TEST_DIRNAME/../dev-image.sh"
  DEV_ROOT="$BATS_TEST_TMPDIR/repo"
  DEV_DATA="$BATS_TEST_TMPDIR/data"
  mkdir -p "$DEV_ROOT/docker" "$DEV_DATA"
  echo "FROM node:22" > "$DEV_ROOT/Dockerfile"
  echo "{}" > "$DEV_ROOT/package-lock.json"
  echo "exec node" > "$DEV_ROOT/docker/entrypoint.sh"
  CALLS="$BATS_TEST_TMPDIR/calls"
  say() { echo "SAY: $1"; }
  quietly() { "$@"; }
}

@test "skips building when root's registry already holds the image built from these inputs, even after dev:reset wiped image.sha" {
  inputs="$(dev_image_inputs "$DEV_ROOT")"
  dev_image_present() { return 0; }
  dev_image_label() { echo "$inputs"; }
  docker() { echo "docker $*" >> "$CALLS"; }
  run ensure_dev_image "$DEV_ROOT" "$DEV_DATA" "127.0.0.1:5000/nowrinkles/app:dev" "http://127.0.0.1:5000"
  assert_success
  assert [ ! -f "$CALLS" ]
}

@test "skips building when root's registry already holds an unlabelled image newer than its inputs" {
  inputs="$(dev_image_inputs "$DEV_ROOT")"
  dev_image_present() { return 0; }
  dev_image_label() { echo ""; }
  dev_image_newer_than_inputs() { return 0; }
  docker() { echo "docker $*" >> "$CALLS"; }
  run ensure_dev_image "$DEV_ROOT" "$DEV_DATA" "127.0.0.1:5000/nowrinkles/app:dev" "http://127.0.0.1:5000"
  assert_success
  assert [ ! -f "$CALLS" ]
  run cat "$DEV_DATA/image.sha"
  assert_output "$inputs"
}

@test "builds with the inputs label and pushes when the image is missing from root's registry" {
  inputs="$(dev_image_inputs "$DEV_ROOT")"
  dev_image_present() { return 1; }
  dev_image_label() { echo ""; }
  docker() { echo "docker $*" >> "$CALLS"; }
  run ensure_dev_image "$DEV_ROOT" "$DEV_DATA" "127.0.0.1:5000/nowrinkles/app:dev" "http://127.0.0.1:5000"
  assert_success
  assert_line "  built and pushed to root's registry"
  run cat "$CALLS"
  assert_output $'docker build --label koala.dev.image-inputs='"${inputs}"$' -t 127.0.0.1:5000/nowrinkles/app:dev '"${DEV_ROOT}"$'\ndocker push 127.0.0.1:5000/nowrinkles/app:dev'
  run cat "$DEV_DATA/image.sha"
  assert_output "$inputs"
}

@test "keeps the image already in root's registry when rebuilding fails offline, saying so, without stamping it as rebuilt" {
  dev_image_present() { return 0; }
  dev_image_label() { echo "older-sha"; }
  docker() { echo "network is unreachable" >&2; return 1; }
  run ensure_dev_image "$DEV_ROOT" "$DEV_DATA" "127.0.0.1:5000/nowrinkles/app:dev" "http://127.0.0.1:5000"
  assert_success
  assert_output --partial "keeping the 127.0.0.1:5000/nowrinkles/app:dev already in root's registry"
  assert [ ! -f "$DEV_DATA/image.sha" ]
}

@test "fails loudly when building fails and root's registry holds no image" {
  dev_image_present() { return 1; }
  dev_image_label() { echo ""; }
  docker() { echo "network is unreachable" >&2; return 1; }
  run ensure_dev_image "$DEV_ROOT" "$DEV_DATA" "127.0.0.1:5000/nowrinkles/app:dev" "http://127.0.0.1:5000"
  assert_failure
  assert_output --partial "network is unreachable"
}
