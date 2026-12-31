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

@test "builds and pushes the one way Koala's images are built, naming its inputs, when the image is missing from root's registry" {
  inputs="$(dev_image_inputs "$DEV_ROOT")"
  dev_image_present() { return 1; }
  dev_image_label() { echo ""; }
  npx() { echo "npx $*" >> "$CALLS"; }
  docker() { echo "docker $*" >> "$CALLS"; }
  run ensure_dev_image "$DEV_ROOT" "$DEV_DATA" "127.0.0.1:5000/nowrinkles/app:dev" "http://127.0.0.1:5000"
  assert_success
  assert_line "  built and pushed to root's registry"
  run cat "$CALLS"
  assert_output "npx tsx ${DEV_ROOT}/tests/lib/dev-image.ts ${DEV_ROOT} 127.0.0.1:5000/nowrinkles/app:dev ${inputs}"
  run cat "$DEV_DATA/image.sha"
  assert_output "$inputs"
}

@test "keeps the image already in root's registry when rebuilding fails offline, saying so, without stamping it as rebuilt" {
  dev_image_present() { return 0; }
  dev_image_label() { echo "older-sha"; }
  npx() { echo "network is unreachable" >&2; return 1; }
  run ensure_dev_image "$DEV_ROOT" "$DEV_DATA" "127.0.0.1:5000/nowrinkles/app:dev" "http://127.0.0.1:5000"
  assert_success
  assert_output --partial "keeping the 127.0.0.1:5000/nowrinkles/app:dev already in root's registry"
  assert [ ! -f "$DEV_DATA/image.sha" ]
}

@test "fails loudly when building fails and root's registry holds no image" {
  dev_image_present() { return 1; }
  dev_image_label() { echo ""; }
  npx() { echo "network is unreachable" >&2; return 1; }
  run ensure_dev_image "$DEV_ROOT" "$DEV_DATA" "127.0.0.1:5000/nowrinkles/app:dev" "http://127.0.0.1:5000"
  assert_failure
  assert_output --partial "network is unreachable"
}

@test "the inputs change when a context file changes, and not when a pruned file changes" {
  before="$(dev_image_inputs "$DEV_ROOT")"
  echo "one more" >> "$DEV_ROOT/package-lock.json"
  run dev_image_inputs "$DEV_ROOT"
  assert_success
  assert [ "$output" != "$before" ]
  echo "x" >> "$DEV_ROOT/package-lock.json"
  after="$(dev_image_inputs "$DEV_ROOT")"
  mkdir -p "$DEV_ROOT/docker/node_modules"
  echo "y" > "$DEV_ROOT/docker/node_modules/dep.js"
  run dev_image_inputs "$DEV_ROOT"
  assert_success
  assert [ "$output" = "$after" ]
}

@test "in a git checkout the inputs track changed and untracked context files, not pruned ones" {
  git -C "$DEV_ROOT" init -q
  git -C "$DEV_ROOT" -c user.email=t@t -c user.name=t add -A
  git -C "$DEV_ROOT" -c user.email=t@t -c user.name=t commit -qm base
  before="$(dev_image_inputs "$DEV_ROOT")"
  echo "changed" >> "$DEV_ROOT/docker/entrypoint.sh"
  run dev_image_inputs "$DEV_ROOT"
  assert_success
  assert [ "$output" != "$before" ]
  git -C "$DEV_ROOT" -c user.email=t@t -c user.name=t checkout -q -- docker/entrypoint.sh
  mkdir -p "$DEV_ROOT/apps"
  echo "new" > "$DEV_ROOT/apps/lib.ts"
  run dev_image_inputs "$DEV_ROOT"
  assert_success
  assert [ "$output" != "$before" ]
  rm "$DEV_ROOT/apps/lib.ts"
  mkdir -p "$DEV_ROOT/apps/node_modules"
  echo "z" > "$DEV_ROOT/apps/node_modules/dep.js"
  run dev_image_inputs "$DEV_ROOT"
  assert_success
  assert [ "$output" = "$before" ]
}

@test "a commit that changes nothing the image is built from leaves the inputs as they were, and one that changes a context file does not" {
  git -C "$DEV_ROOT" init -q
  git -C "$DEV_ROOT" -c user.email=t@t -c user.name=t add -A
  git -C "$DEV_ROOT" -c user.email=t@t -c user.name=t commit -qm base
  before="$(dev_image_inputs "$DEV_ROOT")"
  mkdir -p "$DEV_ROOT/tests"
  echo "a suite passed" > "$DEV_ROOT/tests/LAST-PASSED.md"
  git -C "$DEV_ROOT" -c user.email=t@t -c user.name=t add -A
  git -C "$DEV_ROOT" -c user.email=t@t -c user.name=t commit -qm ledger
  run dev_image_inputs "$DEV_ROOT"
  assert_success
  assert [ "$output" = "$before" ]
  echo "changed" >> "$DEV_ROOT/docker/entrypoint.sh"
  uncommitted="$(dev_image_inputs "$DEV_ROOT")"
  assert [ "$uncommitted" != "$before" ]
  git -C "$DEV_ROOT" -c user.email=t@t -c user.name=t add -A
  git -C "$DEV_ROOT" -c user.email=t@t -c user.name=t commit -qm entrypoint
  run dev_image_inputs "$DEV_ROOT"
  assert_success
  assert [ "$output" != "$before" ]
}

@test "the newest input's change time tracks a source file, not a pruned one" {
  mkdir -p "$DEV_ROOT/apps/backend"
  touch -d "+1 hour" "$DEV_ROOT/apps/backend/a.ts"
  newest="$(dev_image_newest_input_mtime "$DEV_ROOT")"
  assert [ -n "$newest" ]
  touch -d "+2 hours" "$DEV_ROOT/apps/backend/a.ts"
  run dev_image_newest_input_mtime "$DEV_ROOT"
  assert_success
  assert [ "$output" != "$newest" ]
  before2="$output"
  mkdir -p "$DEV_ROOT/apps/node_modules"
  touch -d "+3 hours" "$DEV_ROOT/apps/node_modules/dep.js"
  run dev_image_newest_input_mtime "$DEV_ROOT"
  assert_success
  assert [ "$output" = "$before2" ]
}
