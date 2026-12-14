setup() {
  load ../../testing/unit
  under_test "$BATS_TEST_DIRNAME/../update.sh"
  CALLS="$BATS_TEST_TMPDIR/calls"
  BACKEND_ENV="$BATS_TEST_TMPDIR/backend.env"
  : > "$BACKEND_ENV"
}

in_turn() {
  printf '%s\n' "$@" > "$BATS_TEST_TMPDIR/turns"
}

next_turn() {
  local next
  next="$(head -n1 "$BATS_TEST_TMPDIR/turns")"
  sed -i 1d "$BATS_TEST_TMPDIR/turns"
  printf '%s' "$next"
}

@test "update.sh takes --force and a ref, and refuses any other flag" {
  update_arguments --force v2026.12.11
  assert_equal "$FORCE $TARGET_REF" "1 v2026.12.11"
  run update_arguments --quick
  assert_failure 2
  assert_output "Unknown flag: --quick"
}

@test "Caddy's reload is waited on until its admin answers" {
  in_turn "dial unix /run/caddy: connection refused" "dial unix /run/caddy: connection refused" ""
  docker() {
    case "$1" in
      exec) local said; said="$(next_turn)"; [ -z "$said" ] || { echo "$said"; return 1; } ;;
      inspect) echo true ;;
    esac
  }
  sleep() { echo slept >> "$CALLS"; }
  run reload_caddy new
  assert_success
  run grep -c slept "$CALLS"
  assert_output 2
}

@test "a Caddy that stopped ends the wait for its reload at once, saying so" {
  docker() {
    case "$1" in
      exec) echo "dial unix /run/caddy: connection refused"; return 1 ;;
      inspect) echo false ;;
    esac
  }
  sleep() { echo slept >> "$CALLS"; }
  reload_caddy new || true
  assert_equal "$CADDY_SAID" "Caddy stopped before it took the new Caddyfile: docker logs nowrinkles-caddy says why"
  assert [ ! -f "$CALLS" ]
}

@test "a Caddyfile Caddy refuses ends the reload with what Caddy said" {
  docker() { [ "$1" = exec ] && { printf 'loading\nadapting config: unknown directive\n'; return 1; }; }
  reload_caddy previous || true
  assert_equal "$CADDY_SAID" "Caddy did not take the previous Caddyfile: adapting config: unknown directive"
}

@test "a real root refuses a ref that is not a signed release tag" {
  LAB=0
  git() { case "$1" in fetch) : ;; rev-parse) return 1 ;; esac; }
  TARGET_REF=origin/main
  run release_to_run
  assert_failure
  assert_output --partial "Refusing origin/main: root moves only onto a signed release tag."
}

@test "a real root refuses a tag its signers did not sign" {
  LAB=0
  SIGNERS=/etc/koala/release-signers
  VERIFY="$BATS_TEST_TMPDIR/verify"
  git() { :; }
  bash() { return 1; }
  TARGET_REF=v2026.12.11
  run release_to_run
  assert_failure
  assert_output --partial "Refusing v2026.12.11: root moves only onto a release signed by a key in /etc/koala/release-signers"
}

@test "a lab takes any ref, and names a tag as the release" {
  LAB=1
  SIGNERS="$BATS_TEST_TMPDIR/no-signers"
  git() { :; }
  TARGET_REF=v2026.12.11
  release_to_run > /dev/null
  assert_equal "$REF $RELEASE_NAME" "v2026.12.11 v2026.12.11"
  git() { case "$1" in rev-parse) return 1 ;; esac; }
  TARGET_REF=""
  release_to_run > /dev/null
  assert_equal "$REF|$RELEASE_NAME" "origin/main|"
}

@test "only a signed release's image goes to a real root's instances" {
  LAB=0
  RELEASE_NAME=""
  REF=origin/main
  run publish_image abc
  assert_failure
  assert_output --partial "only a signed release's image goes to instances, and origin/main is not one"
}

@test "an image is given to instances by tag and digest" {
  LAB=1
  PREVIOUS_TAG=""
  curl() { case "$*" in *tags/list*) echo '{"tags":["abc"]}' ;; *manifests*) printf 'Docker-Content-Digest: sha256:feed\r\n' ;; esac; }
  publish_image abc > /dev/null
  run cat "$BACKEND_ENV"
  assert_output $'INSTANCE_IMAGE_TAG=abc\nINSTANCE_IMAGE_DIGEST=sha256:feed'
}

@test "a rollback that cannot build the previous release says what is left and how to finish" {
  PREVIOUS_COMMIT=0123456789abcdef
  NEW_COMMIT=fedcba9876543210
  PREVIOUS_RELEASE=v2026.12.10
  REPO_DIR=/opt/nowrinkles
  REACHED=(harden k3s image)
  run unbuilt "Build failed" "it did not build"
  assert_failure
  assert_output --partial "Build failed. The rollback stopped: 0123456789ab is checked out but not built, since it did not build. nowrinkles still runs 0123456789ab as it was started, and must not restart before that checkout is built. Left as fedcba987654 made them: the host's settings; root's k3s; the instance image instances move to. Fix what failed above, then run: bash /opt/nowrinkles/scripts/root-node/update.sh v2026.12.10"
}

@test "the update refuses work in flight unless forced" {
  REPO_DIR="$BATS_TEST_TMPDIR"
  printf 'services:\n  temporal-schema:\n    image: temporalio/admin-tools:1.32.2\n' > "$REPO_DIR/docker-compose.temporal.yml"
  docker() {
    case "$1 $*" in
      "ps "*) echo nowrinkles-temporal-1 ;;
      *"workflow list"*) printf 'Running  wf-busy\nRunning  wf-idle\n' ;;
      *"--workflow-id wf-busy"*) echo '{"pendingActivities":[{}]}' ;;
      *"--workflow-id wf-idle"*) echo '{}' ;;
    esac
  }
  FORCE=0
  run work_in_flight
  assert_failure
  assert_output --partial "1 workflow(s) wait on a timer or a person"
  assert_output --partial "1 workflow(s) are running. Wait, or re-run with --force (costs them one retry attempt)."
  FORCE=1
  run work_in_flight
  assert_success
  assert_output --partial "1 workflow(s) running — continuing anyway (--force)"
}

@test "a standing workflow the running release names holds no update back while it is busy, and work a person waits on still does" {
  REPO_DIR="$BATS_TEST_TMPDIR"
  printf 'services:\n  temporal-schema:\n    image: temporalio/admin-tools:1.32.2\n' > "$REPO_DIR/docker-compose.temporal.yml"
  mkdir -p "$REPO_DIR/apps/backend/src/scripts"
  : > "$REPO_DIR/apps/backend/src/scripts/standing-workflows.ts"
  LISTED='Running  dependency-watch\nRunning  wf-busy\n'
  docker() {
    case "$1 $*" in
      "ps "*) echo nowrinkles-temporal-1 ;;
      *"workflow list"*) printf "$LISTED" ;;
      *"--workflow-id dependency-watch"*) echo '{"pendingActivities":[{}]}' ;;
      *"--workflow-id wf-busy"*) echo '{"pendingActivities":[{}]}' ;;
    esac
  }
  npx() {
    [ "$PWD" = "$REPO_DIR" ] && [ "$*" = "tsx apps/backend/src/scripts/standing-workflows.ts" ] || { echo "unexpected npx $* in $PWD" >&2; return 1; }
    echo 'npm notice New major version of npm available! wf-busy' >&2
    printf 'dependency-watch\nstored-files-sweep\n'
  }
  FORCE=0
  run work_in_flight
  assert_failure
  assert_output --partial "dependency-watch stands and is busy now; root starts it again as it comes back, so it holds no update back"
  assert_output --partial "Working now: wf-busy"
  assert_output --partial "1 workflow(s) are running. Wait, or re-run with --force"
  LISTED='Running  dependency-watch\n'
  run work_in_flight
  assert_success
  assert_output --partial "Nothing in flight"
}

@test "a running release that names no standing workflows has every busy one hold the update back, and says so" {
  REPO_DIR="$BATS_TEST_TMPDIR"
  printf 'services:\n  temporal-schema:\n    image: temporalio/admin-tools:1.32.2\n' > "$REPO_DIR/docker-compose.temporal.yml"
  docker() {
    case "$1 $*" in
      "ps "*) echo nowrinkles-temporal-1 ;;
      *"workflow list"*) printf 'Running  dependency-watch\n' ;;
      *"--workflow-id dependency-watch"*) echo '{"pendingActivities":[{}]}' ;;
    esac
  }
  FORCE=0
  run work_in_flight
  assert_failure
  assert_output --partial "The release root runs names no standing workflows (it has no apps/backend/src/scripts/standing-workflows.ts), so every busy workflow holds the update back"
  assert_output --partial "1 workflow(s) are running."
}

@test "a standing workflow list the running release cannot say stops the update, saying why" {
  REPO_DIR="$BATS_TEST_TMPDIR"
  printf 'services:\n  temporal-schema:\n    image: temporalio/admin-tools:1.32.2\n' > "$REPO_DIR/docker-compose.temporal.yml"
  mkdir -p "$REPO_DIR/apps/backend/src/scripts"
  : > "$REPO_DIR/apps/backend/src/scripts/standing-workflows.ts"
  docker() {
    case "$1 $*" in
      "ps "*) echo nowrinkles-temporal-1 ;;
      *"workflow list"*) printf 'Running  dependency-watch\n' ;;
    esac
  }
  npx() { echo "Cannot find module" >&2; return 1; }
  FORCE=0
  run work_in_flight
  assert_failure
  assert_output --partial "Could not read which workflows the release root runs keeps standing: Cannot find module. Nothing was changed."
}

@test "people's addresses Caddy serves come from the backend's settings when root's compose settings lack them" {
  cd "$BATS_TEST_TMPDIR"
  : > .env
  echo "INGRESS_DOMAIN=people.example" > "$BACKEND_ENV"
  people_domain_for_caddy > /dev/null
  run cat .env
  assert_output "INGRESS_DOMAIN=people.example"
}

@test "a platform key too short to be one is made again in its place" {
  openssl() { printf '%064d\n' 7; }
  printf 'SESSION_KEY=short\n' > "$BACKEND_ENV"
  run ensure_platform_keys
  assert_line --partial "SESSION_KEY generated"
  run grep '^SESSION_KEY=' "$BACKEND_ENV"
  assert_output "SESSION_KEY=$(printf '%064d' 7)"
  ensure_platform_keys > /dev/null
  run grep -c '^DATA_KEY=' "$BACKEND_ENV"
  assert_output 1
}

@test "only root updates root" {
  id() { echo 1000; }
  run main
  assert_failure
  assert_output --partial "Run as root — this restarts a systemd unit."
}

@test "moving root onto a release from before the check of root's k3s sets k3s up as that release does, and says so" {
  cd "$BATS_TEST_TMPDIR"
  mkdir -p scripts/root-node
  bash() { echo "bash $*" >> "$CALLS"; }
  npx() { echo "npx $*" >> "$CALLS"; }
  run update_k3s
  assert_success
  assert_output --partial "this release predates the check of root's k3s, so its k3s is set up by k3s.sh alone, as that release does"
  run cat "$CALLS"
  assert_output "bash scripts/root-node/k3s.sh"
}

@test "a release that carries the check of root's k3s runs it after k3s.sh" {
  cd "$BATS_TEST_TMPDIR"
  mkdir -p apps/backend/src/scripts
  : > apps/backend/src/scripts/root-k3s.ts
  bash() { echo "bash $*" >> "$CALLS"; }
  npx() { echo "npx $*" >> "$CALLS"; }
  run update_k3s
  assert_success
  run cat "$CALLS"
  assert_output "bash scripts/root-node/k3s.sh
npx tsx apps/backend/src/scripts/root-k3s.ts"
}
