setup() {
  load ../../testing/unit
  REPO_DIR="$BATS_TEST_TMPDIR/repo"
  under_test "$BATS_TEST_DIRNAME/../release-watch.sh"
  mkdir -p "$REPO_DIR/.git"
  ORIGIN=https://github.com/Luno89/provisioning.git
  CURRENT=v2026.12.01
  HOTFIX=""
  id() { echo 0; }
  git() {
    case "$*" in
      *"remote get-url origin") echo "$ORIGIN" ;;
      *describe*) [ -n "$CURRENT" ] && echo "$CURRENT" ;;
      *"rev-parse --short=12 HEAD") echo 0123456789ab ;;
      *"rev-parse -q --verify"*) return 0 ;;
      *for-each-ref*) [ -z "$HOTFIX" ] || echo "Hotfix released from $HOTFIX" ;;
    esac
  }
  published() {
    CODE="$1"
    BODY="$2"
    curl() {
      local out=""
      while [ $# -gt 0 ]; do [ "$1" = -o ] && out="$2"; shift; done
      printf '%s' "$BODY" > "$out"
      printf '%s' "$CODE"
    }
  }
  node() { sed -nE 's/.*"tag_name":"([^"]*)".*/\1/p'; }
  bash() { echo "bash ${1##*/} ${*:2}"; }
  cp() { :; }
}

@test "a checkout from GitHub is followed by its repository's slug, either way of cloning it" {
  run github_slug https://github.com/Luno89/provisioning.git
  assert_output Luno89/provisioning
  run github_slug git@github.com:Luno89/provisioning
  assert_output Luno89/provisioning
  run github_slug https://gitlab.com/Luno89/provisioning.git
  assert_output ''
}

@test "a release tag is a date, with a number after it for a second release that day" {
  run release_tag v2026.12.11
  assert_success
  run release_tag v2026.12.11-2
  assert_success
  for tag in main v2026.12 2026.12.11 v2026.12.11-rc1; do
    run release_tag "$tag"
    assert_failure
  done
}

@test "a root that runs a release newer than the newest published one is left on it" {
  run newer_than_published v2026.12.11 v2026.12.01
  assert_success
  run newer_than_published v2026.12.01 v2026.12.11
  assert_failure
  run newer_than_published '' v2026.12.11
  assert_failure
}

@test "only root moves root onto a release" {
  id() { echo 1000; }
  run main
  assert_failure
  assert_output "Run as root: update.sh restarts a systemd unit."
}

@test "a root with no checkout is refused, pointing at bootstrap.sh" {
  rm -rf "$REPO_DIR/.git"
  run main
  assert_failure
  assert_output "No repo at ${REPO_DIR}. Run bootstrap.sh first."
}

@test "the newest published release is moved onto with update.sh run from a copy beside its helpers" {
  published 200 '{"tag_name":"v2026.12.11"}'
  run main
  assert_success
  assert_output $'moving root from v2026.12.01 to v2026.12.11\nbash update.sh v2026.12.11'
}

@test "root already on the newest release stays" {
  published 200 '{"tag_name":"v2026.12.01"}'
  run main
  assert_success
  assert_output "root runs v2026.12.01, the newest release"
}

@test "nothing published yet is looked for again next time" {
  published 404 ''
  run main
  assert_success
  assert_output "found no published release of Luno89/provisioning on GitHub; looking again next time"
}

@test "GitHub not saying which release is newest fails the watch, with what it said" {
  published 503 'upstream unavailable'
  run main
  assert_failure
  assert_output "GitHub did not say which release of Luno89/provisioning is newest (503): upstream unavailable"
}

@test "a published release that names no tag fails the watch" {
  published 200 '{}'
  run main
  assert_failure
  assert_output "GitHub's newest release of Luno89/provisioning names no tag"
}

@test "a hotfix is moved onto only when the operator names it" {
  published 200 '{"tag_name":"v2026.12.11"}'
  HOTFIX=v2026.12.01
  run main
  assert_success
  assert_output "v2026.12.11 is a hotfix, released without the gates; root moves onto it only when the operator names it: bash ${REPO_DIR}/scripts/root-node/release-watch.sh v2026.12.11"
  run main v2026.12.11
  assert_output $'moving root from v2026.12.01 to v2026.12.11\nbash update.sh v2026.12.11'
}

@test "a named ref that is not a release tag is refused" {
  run main main
  assert_failure
  assert_output "main is not a release tag"
}

@test "a checkout not from GitHub has no releases to follow" {
  ORIGIN=https://gitlab.com/Luno89/provisioning.git
  run main
  assert_failure
  assert_output "root's checkout does not come from GitHub (https://gitlab.com/Luno89/provisioning.git), so there are no published releases to follow"
}
