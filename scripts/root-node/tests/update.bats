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

release_that_answers() {
  cd "$BATS_TEST_TMPDIR"
  mkdir -p apps/backend/src/scripts
  : > apps/backend/src/scripts/can-go-back.ts
}

@test "the release root holds is asked whether another can run root's data, and a yes says so" {
  release_that_answers
  npx() { echo "npx $*" >> "$CALLS"; echo 'npm notice New major version of npm available!' >&2; }
  run can_go_back v2026.12.18
  assert_success
  assert_output --partial "v2026.12.18 can run root's data as it is now"
  run cat "$CALLS"
  assert_output "npx tsx apps/backend/src/scripts/can-go-back.ts v2026.12.18"
}

@test "a no comes back with every reason the release gave, and none of what npm said beside it" {
  release_that_answers
  npx() { echo 'npm notice New major version of npm available!' >&2; printf '2 accounts have no current email\nevery run is dated\n'; return 3; }
  asked=0
  can_go_back v2026.12.18 || asked=$?
  assert_equal "$asked" 3
  assert_equal "$WHY_NOT_BACK" "2 accounts have no current email. every run is dated"
}

@test "a question the release could not answer is told apart from a no, with what stopped it" {
  release_that_answers
  npx() { echo 'half an answer'; echo '[can-go-back] failed: connect ECONNREFUSED 127.0.0.1:27017' >&2; return 1; }
  asked=0
  can_go_back v2026.12.18 || asked=$?
  assert_equal "$asked" 1
  assert_equal "$WHY_NOT_BACK" "[can-go-back] failed: connect ECONNREFUSED 127.0.0.1:27017"
}

@test "a release from before the question could be asked names no change that cannot be undone, and says so" {
  cd "$BATS_TEST_TMPDIR"
  run can_go_back v2026.12.18
  assert_success
  assert_output --partial "The release checked out names no change to root's data that an earlier release cannot run (it has no apps/backend/src/scripts/can-go-back.ts)"
}

@test "moving root to a release that cannot run its data is refused before anything changes, saying why and what can be done" {
  release_that_answers
  npx() { echo '2 accounts have no current email, since someone else took the address each of them had'; return 3; }
  REF=v2026.12.18
  PREVIOUS_COMMIT=fedcba9876543210
  PREVIOUS_RELEASE=v2026.12.29
  run data_runs_on_release
  assert_failure
  assert_output --partial "Refusing v2026.12.18: it cannot run root's data as it is now. 2 accounts have no current email, since someone else took the address each of them had. Nothing was changed, and root stays on v2026.12.29. Root goes forward from here: what is wrong on this release is fixed by a release after it. The only way back to v2026.12.18 is to restore a backup of root made before this happened (docs/runbook.md, Restoring root from backup), which takes back everything root recorded since."
}

@test "moving root is refused when the release it runs cannot be asked, and is let through when it says yes" {
  release_that_answers
  REF=v2026.12.18
  PREVIOUS_COMMIT=fedcba9876543210
  PREVIOUS_RELEASE=""
  npx() { echo 'MongoServerSelectionError: connect ECONNREFUSED' >&2; return 1; }
  run data_runs_on_release
  assert_failure
  assert_output --partial "Could not ask the release root runs whether v2026.12.18 can run root's data: MongoServerSelectionError: connect ECONNREFUSED. Nothing was changed."
  npx() { :; }
  run data_runs_on_release
  assert_success
}

@test "root's data is checked against the release after it is known and verified, and before its files are checked out" {
  REPO_DIR="$BATS_TEST_TMPDIR"
  mkdir -p "$REPO_DIR/.git"
  id() { echo 0; }
  for stage in root_libraries root_kind release_helpers work_in_flight previous_release snapshot release_to_run check_out_release; do
    eval "${stage}() { echo ${stage} >> \"\$CALLS\"; }"
  done
  data_runs_on_release() { echo data_runs_on_release >> "$CALLS"; exit 1; }
  run main v2026.12.18
  assert_failure
  run tail -n 2 "$CALLS"
  assert_output $'release_to_run\ndata_runs_on_release'
}

failed_update() {
  release_that_answers
  PREVIOUS_COMMIT=0123456789abcdef
  NEW_COMMIT=fedcba9876543210
  PREVIOUS_RELEASE=v2026.12.18
  PREVIOUS_TAG=""
  REPO_DIR=/opt/nowrinkles
  git() { echo "git $*" >> "$CALLS"; }
}

@test "a failed update does not go back to a release that cannot run what it wrote, and says where that leaves root" {
  failed_update
  REACHED=(harden k3s image seed units)
  npx() { echo "npx $*" >> "$CALLS"; echo '2 accounts have no current email'; return 3; }
  run roll_back "This release's units did not install"
  assert_failure
  assert_output --partial "This release's units did not install. Root was not rolled back: v2026.12.18 cannot run root's data as fedcba987654 left it. 2 accounts have no current email. /opt/nowrinkles holds fedcba987654's files, and nothing of v2026.12.18 was put back. nowrinkles still runs 0123456789ab as it was started; a restart would start it on fedcba987654's files, which this update did not finish setting up. Left as fedcba987654 made them: the host's settings; root's k3s; the instance image instances move to; the catalogues in Mongo; the systemd units. Root goes forward from here: move it onto a release that fixes what failed above (bash /opt/nowrinkles/scripts/root-node/release-watch.sh <its tag>). The only way back to v2026.12.18 is to restore a backup of root made before this update (docs/runbook.md, Restoring root from backup), which takes back everything root recorded since."
  run cat "$CALLS"
  assert_output "npx tsx apps/backend/src/scripts/can-go-back.ts v2026.12.18"
}

@test "a failed update that restarted root, and cannot ask whether the release before can run its data, stays forward and says how to ask again" {
  failed_update
  PREVIOUS_RELEASE=""
  REACHED=(seed restarted)
  npx() { echo 'MongoServerSelectionError: connect ECONNREFUSED' >&2; return 1; }
  run roll_back "Root did not say it is ready on fedcba987654"
  assert_failure
  assert_output --partial "Root did not say it is ready on fedcba987654. Root was not rolled back: fedcba987654 could not be asked whether 0123456789ab can run root's data as it left it (MongoServerSelectionError: connect ECONNREFUSED), and root goes back only to a release known to run its data. /opt/nowrinkles holds fedcba987654's files, and nothing of 0123456789ab was put back. nowrinkles was restarted on fedcba987654 and is not ready. Left as fedcba987654 made them: the catalogues in Mongo. Once the question can be answered, bash /opt/nowrinkles/scripts/root-node/update.sh 0123456789ab asks it again and goes back if root may."
  assert [ ! -f "$CALLS" ]
}

@test "a failed update that never reached Mongo goes back without asking, since it wrote nothing there" {
  failed_update
  REACHED=(harden)
  npx() { echo "npx $*" >> "$CALLS"; return 3; }
  ensure_cdktf_bindings() { return 1; }
  run roll_back "Root's k3s did not take this release's settings"
  assert_failure
  assert_output --partial "The rollback stopped: 0123456789ab is checked out but not built, since its CDKTF bindings could not be made"
  run cat "$CALLS"
  assert_output $'git clean -fdqX packages/cdktf-infra/.gen\ngit checkout --detach 0123456789abcdef'
}

@test "a failed update goes back once the release it leaves says the one before can run root's data" {
  failed_update
  REACHED=(seed)
  npx() { echo "npx $*" >> "$CALLS"; }
  ensure_cdktf_bindings() { return 1; }
  run roll_back "The catalogues did not seed"
  assert_failure
  assert_output --partial "The rollback stopped: 0123456789ab is checked out but not built"
  run cat "$CALLS"
  assert_output $'npx tsx apps/backend/src/scripts/can-go-back.ts v2026.12.18\ngit clean -fdqX packages/cdktf-infra/.gen\ngit checkout --detach 0123456789abcdef'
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

a_watched_root() {
  WATCH_UNITS="$BATS_TEST_TMPDIR/systemd"
  UPDATING="$BATS_TEST_TMPDIR/run/updating"
  mkdir -p "$WATCH_UNITS"
  touch "$WATCH_UNITS/koala-watch-check.service" "$WATCH_UNITS/koala-watch-record.service"
  systemctl() { echo "systemctl $* updating=$(cat "$UPDATING" 2>/dev/null)" >> "$CALLS"; }
}

@test "the watch looks at root once more before an update, knows it runs, and records root as it leaves it" {
  a_watched_root
  watch_update_begins
  run cat "$CALLS"
  assert_output 'systemctl start koala-watch-check.service updating='
  run cat "$UPDATING"
  assert_output "$$"
  : > "$CALLS"
  run watch_update_ended
  assert_success
  assert_output --partial "root's watch has recorded root as this update leaves it, and tells what changes from here"
  run cat "$CALLS"
  assert_output "systemctl start koala-watch-record.service updating=$$"
  assert [ ! -f "$UPDATING" ]
}

@test "an update that stops anywhere still has the watch record what it changed, and keeps how it ended" {
  a_watched_root
  run bash -c 'source "$1"; ok() { echo "$1"; }; WATCH_UNITS="$2"; UPDATING="$3"; CALLS="$4"; systemctl() { echo "$*" >> "$CALLS"; }; trap update_ends EXIT; BINDINGS=""; VERIFY=""; watch_update_begins; die "stopped here"' _ "$BATS_TEST_DIRNAME/../update.sh" "$WATCH_UNITS" "$UPDATING" "$CALLS"
  assert_failure 1
  run cat "$CALLS"
  assert_output $'start koala-watch-check.service\nstart koala-watch-record.service'
}

@test "a root from before it was watched updates without one, and one whose watch cannot record says so" {
  WATCH_UNITS="$BATS_TEST_TMPDIR/none"
  UPDATING="$BATS_TEST_TMPDIR/run/updating"
  watch_update_begins
  watch_update_ended
  assert [ ! -f "$CALLS" ]
  a_watched_root
  mkdir -p "$BATS_TEST_TMPDIR/run"
  echo "$$" > "$UPDATING"
  systemctl() { return 1; }
  run watch_update_ended
  assert_success
  assert_output --partial "root's watch did not record root as this update leaves it, so it will tell what the update changed: journalctl -u koala-watch-record.service says why"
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
