setup() {
  load ../../testing/unit
  REPO_DIR="$BATS_TEST_TMPDIR/repo"
  mkdir -p "$REPO_DIR/apps/backend" "$REPO_DIR/node_modules/.bin"
  under_test "$BATS_TEST_DIRNAME/../root-ready.sh"
  ROOT_SETTINGS="$REPO_DIR/apps/backend/.env"
  printf 'METRICS_TOKEN=the-token\nHEALTH_PORT=4555\n' > "$ROOT_SETTINGS"
  ACTIVE=yes
  restarts 0
  sleep() { :; }
  systemctl() {
    case "$1" in
      show) next_of restarts ;;
      is-active) [ "$ACTIVE" = yes ] ;;
    esac
  }
}

in_turn() {
  local name="$1"
  shift
  printf '%s\n' "$@" > "$BATS_TEST_TMPDIR/$name"
}

next_of() {
  local file="$BATS_TEST_TMPDIR/$1" next
  next="$(head -n1 "$file")"
  [ "$(wc -l < "$file")" -le 1 ] || sed -i 1d "$file"
  printf '%s' "${next//\\n/$'\n'}"
}

restarts() { in_turn restarts "$@"; }

answers() {
  in_turn answers "$@"
  curl() { next_of answers; }
}

verdicts() {
  in_turn verdicts "$@"
  verdict_of() { next_of verdicts; echo; }
}

@test "a root nothing answers for yet is waited on, without asking for a verdict" {
  run verdict_of 000 ''
  assert_success
  assert_output "waiting nothing answers yet"
  run verdict_of '' ''
  assert_output "waiting nothing answers yet"
}

@test "what root answered is judged by the verdict beside the script, with the checkout's own tsx" {
  printf '#!/usr/bin/env bash\necho "judged $2 for $1: $(cat)"\n' > "$REPO_DIR/node_modules/.bin/tsx"
  chmod +x "$REPO_DIR/node_modules/.bin/tsx"
  run verdict_of 503 '{"waiting":"cluster"}'
  assert_success
  assert_output "judged ${REPO_DIR} for ${BATS_TEST_DIRNAME%/tests}/ready-verdict.ts: {\"waiting\":\"cluster\"}"
}

@test "a setting is the last line naming it, and missing when nothing names it" {
  printf 'HEALTH_PORT=1\nHEALTH_PORT=2\n' >> "$ROOT_SETTINGS"
  run root_setting HEALTH_PORT
  assert_output 2
  run root_setting NOT_THERE
  assert_success
  assert_output ''
  rm "$ROOT_SETTINGS"
  run root_setting HEALTH_PORT
  assert_success
  assert_output ''
}

@test "a unit gave up when it stopped or restarted since the wait began, and not otherwise" {
  run gave_up nowrinkles 0
  assert_failure
  restarts 1
  run gave_up nowrinkles 0
  assert_success
  restarts 0
  ACTIVE=no
  run gave_up nowrinkles 0
  assert_success
}

@test "the wait refuses at once when root's settings hold no token to read its readiness with" {
  printf 'HEALTH_PORT=4555\n' > "$ROOT_SETTINGS"
  run wait_for_root_ready
  assert_failure
  assert_output "  METRICS_TOKEN is not in root's settings (${ROOT_SETTINGS}), so what root waits on cannot be read; root-settings.sh writes it"
}

@test "the wait refuses when systemd cannot say how often root restarted, since then a restart could not end it" {
  systemctl() { return 1; }
  run wait_for_root_ready
  assert_failure
  assert_output "  systemd does not say how often nowrinkles restarted, so a restart could not end the wait"
}

@test "the wait asks with the token in curl's config, never on its command line, and ends when root says it is ready" {
  curl() { printf '%s\n' "$*" > "$BATS_TEST_TMPDIR/args"; cat > "$BATS_TEST_TMPDIR/config"; printf '{}\n200'; }
  verdicts ready
  run wait_for_root_ready
  assert_success
  assert_output ''
  run cat "$BATS_TEST_TMPDIR/config"
  assert_output 'header = "Authorization: Bearer the-token"'
  run grep -c the-token "$BATS_TEST_TMPDIR/args"
  assert_output 0
}

@test "the wait goes on while root is waiting, and ends the moment root says it never will be ready" {
  answers '{}\n503' '{}\n503'
  verdicts 'waiting on the cluster' 'hopeless it will not retry the cluster'
  run wait_for_root_ready
  assert_failure
  assert_output "  root will never be ready: it will not retry the cluster"
}

@test "the wait refuses a verdict it does not know rather than reading it as waiting" {
  answers '{}\n200'
  verdicts 'perhaps'
  run wait_for_root_ready
  assert_failure
  assert_output "  root's answer (200) could not be judged: ${BATS_TEST_DIRNAME%/tests}/ready-verdict.ts said 'perhaps'"
}

@test "the wait refuses when the verdict could not run" {
  answers '{}\n200'
  verdict_of() { return 1; }
  run wait_for_root_ready
  assert_failure
  assert_output "  root's answer (200) could not be judged: ${BATS_TEST_DIRNAME%/tests}/ready-verdict.ts did not run with ${REPO_DIR}'s tsx and readiness"
}

@test "the wait ends when root restarts before it said it is ready, saying what it waited on" {
  answers '{}\n503'
  verdicts 'waiting on the cluster'
  restarts 0 1
  run wait_for_root_ready
  assert_failure
  assert_output "  root restarted or stopped before it said it is ready (on the cluster)"
}

@test "a release older than readiness is waited on until it answers at all" {
  answers 000 000 404
  run wait_for_release_without_readiness
  assert_success
  assert_output "  this release predates /api/ready, so only its answering is waited on"
}

@test "a release older than readiness that stops before it answers ends the wait" {
  answers 000
  ACTIVE=no
  run wait_for_release_without_readiness
  assert_failure
  assert_line "  root restarted or stopped before it answered"
}

@test "which wait applies is the checked-out commit's: none checked out is refused" {
  git() { return 1; }
  run wait_for_root
  assert_failure
  assert_output "  ${REPO_DIR} has no commit checked out, so which wait applies cannot be told"
}

@test "a commit that serves readiness is waited on through it, an older one through its answering" {
  wait_for_root_ready() { echo "through readiness"; }
  wait_for_release_without_readiness() { echo "through answering"; }
  git() { case "$*" in *rev-parse*) return 0 ;; *cat-file*) return 0 ;; esac; }
  run wait_for_root
  assert_output "through readiness"
  git() { case "$*" in *rev-parse*) return 0 ;; *cat-file*) return 1 ;; esac; }
  run wait_for_root
  assert_output "through answering"
}

@test "the host worker's wait refuses a missing or zero HEALTH_PORT, naming the step that sets it" {
  printf 'METRICS_TOKEN=t\n' > "$ROOT_SETTINGS"
  run wait_for_host_worker
  assert_failure
  assert_output "  HEALTH_PORT in root's settings is missing, so whether the host worker runs cannot be read; root-settings.sh sets it"
  printf 'HEALTH_PORT=0\n' > "$ROOT_SETTINGS"
  run wait_for_host_worker
  assert_output "  HEALTH_PORT in root's settings is 0, so whether the host worker runs cannot be read; root-settings.sh sets it"
}

@test "the host worker is waited on through its own health port until it says it runs" {
  answers 000 '' 503 200
  run wait_for_host_worker
  assert_success
  assert_output ''
}

@test "something else answering on the host worker's port ends the wait, naming what it said" {
  answers 404
  run wait_for_host_worker
  assert_failure
  assert_output "  something other than the host worker answers on 127.0.0.1:4555 (404)"
}

@test "a host worker that restarts before it says it runs ends the wait, pointing at its journal" {
  answers 503
  restarts 0 2
  run wait_for_host_worker
  assert_failure
  assert_output "  the host worker (nowrinkles-workers) restarted or stopped before it said it runs: journalctl -u nowrinkles-workers says why"
}

@test "root runs once root said it is ready and then its host worker, and not when root did not" {
  wait_for_root() { echo root; }
  wait_for_host_worker() { echo worker; }
  run wait_for_root_running
  assert_success
  assert_output $'root\nworker'
  wait_for_root() { return 1; }
  run wait_for_root_running
  assert_failure
  assert_output ''
}

@test "run as wait it waits for root to run; run with nothing it does nothing" {
  wait_for_root_running() { echo waited; }
  run main wait
  assert_success
  assert_output waited
  run main
  assert_success
  assert_output ''
}
