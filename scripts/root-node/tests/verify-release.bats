setup() {
  load ../../testing/unit
  SIGNERS="$BATS_TEST_TMPDIR/release-signers"
  RELEASE_SIGNERS="$SIGNERS"
  under_test "$BATS_TEST_DIRNAME/../verify-release.sh"
  echo "ssh-ed25519 AAAAroot root" > "$SIGNERS"
  KIND=tag
  SIGNED_BY=AAAAroot
  NAMES="ssh-ed25519 AAAAnext next"
  PREVIOUS=v2026.12.01
  PINNED_SIGNERS="ssh-ed25519 AAAApinned pinned"
  fingerprints() { grep -oE 'AAAA[a-z]+' "$1" || true; }
  git() {
    case "$*" in
      *cat-file*) echo "$KIND" ;;
      *verify-tag*) local file; file="${4#gpg.ssh.allowedSignersFile=}"; grep -q "$SIGNED_BY" "$file" || { echo "error: no signature"; return 1; } ;;
      *"rev-parse"*) echo 0123456789abcdef0123456789abcdef01234567 ;;
      *"show 0123456789abcdef0123456789abcdef01234567:"*) [ -n "$NAMES" ] || return 128; printf '%s\n' "$NAMES" ;;
      *describe*) [ -n "$PREVIOUS" ] || { echo "fatal: No names found"; return 128; }; echo "$PREVIOUS" ;;
      *"show refs/tags/v2026.12.01:"*) echo "ssh-ed25519 AAAAroot root" ;;
    esac
  }
}

@test "a tag signed by a key root trusts names its commit" {
  run tag /repo v2026.12.11
  assert_success
  assert_output 0123456789abcdef0123456789abcdef01234567
}

@test "a lightweight tag, or one no trusted key signed, is refused" {
  KIND=commit
  run tag /repo v2026.12.11
  assert_failure
  assert_output "v2026.12.11 is not an annotated tag"
  KIND=tag
  SIGNED_BY=AAAAstranger
  run tag /repo v2026.12.11
  assert_failure
  assert_output "v2026.12.11 is not signed by a key in ${SIGNERS}: error: no signature"
}

@test "with no signers kept, no tag is trusted" {
  : > "$SIGNERS"
  run tag /repo v2026.12.11
  assert_failure
  assert_output "no release signers at ${SIGNERS}, so no tag can be trusted"
}

@test "adopting a signed release makes the signers it names root's" {
  run adopt /repo v2026.12.11
  assert_success
  assert_line "v2026.12.11, signed by a key root trusted, names who signs releases from now on: root trusts AAAAnext"
  run cat "$SIGNERS"
  assert_output "ssh-ed25519 AAAAnext next"
}

@test "a release that names no signers, or names no key, is not adopted and root keeps its signers" {
  NAMES=""
  run adopt /repo v2026.12.11
  assert_failure
  assert_output "v2026.12.11 names no release signers in scripts/root-node/release-signers, so root keeps trusting AAAAroot and does not move onto it"
  NAMES="# nobody"
  run adopt /repo v2026.12.11
  assert_failure
  assert_output "v2026.12.11's scripts/root-node/release-signers holds no key, so root keeps trusting AAAAroot and does not move onto it"
  run cat "$SIGNERS"
  assert_output "ssh-ed25519 AAAAroot root"
  run ls "$BATS_TEST_TMPDIR"
  refute_output --partial "release-signers."
}

@test "a release is checked against the signers the release before it names, never its own" {
  run after /repo v2026.12.11
  assert_success
  assert_output 0123456789abcdef0123456789abcdef01234567
  SIGNED_BY=AAAAnext
  run after /repo v2026.12.11
  assert_failure
  assert_output "v2026.12.11 is not signed by a key in v2026.12.01's scripts/root-node/release-signers or pinned in verify-release.sh: error: no signature"
}

@test "a tag signed by a key verify-release.sh pins is taken, though the release before it does not name that key" {
  SIGNED_BY=AAAApinned
  run after /repo image-odoo-20.0-0123456789ab
  assert_success
  assert_output 0123456789abcdef0123456789abcdef01234567
}

@test "with real keys, a pinned key's tag is taken after a release that names another, and an unpinned key's is refused" {
  unset -f git fingerprints
  local repo="$BATS_TEST_TMPDIR/repo" keys="$BATS_TEST_TMPDIR/keys" name
  mkdir -p "$repo/scripts/root-node" "$keys"
  for name in named pinned stranger; do ssh-keygen -q -t ed25519 -N '' -C "$name" -f "$keys/$name"; done
  PINNED_SIGNERS="pinned namespaces=\"git\" $(cat "$keys/pinned.pub")"
  signed() { git -C "$repo" -c gpg.format=ssh -c "user.signingkey=$keys/$1" -c user.name=t -c user.email=t@t tag -s "$2" -m "$2"; }
  git -C "$repo" init -q
  printf 'named namespaces="git" %s\n' "$(cat "$keys/named.pub")" > "$repo/scripts/root-node/release-signers"
  git -C "$repo" add -A
  git -C "$repo" -c user.name=t -c user.email=t@t commit -qm release
  signed named v2026.12.01
  git -C "$repo" -c user.name=t -c user.email=t@t commit -q --allow-empty -m image
  signed pinned image-odoo-20.0-0123456789ab
  signed stranger image-odoo-20.0-ba9876543210
  run after "$repo" image-odoo-20.0-0123456789ab
  assert_success
  assert_output "$(git -C "$repo" rev-parse HEAD)"
  run after "$repo" image-odoo-20.0-ba9876543210
  assert_failure
  assert_output --partial "image-odoo-20.0-ba9876543210 is not signed by a key in v2026.12.01's scripts/root-node/release-signers or pinned in verify-release.sh"
}

@test "the first release has nothing before it to vouch for it" {
  PREVIOUS=""
  run after /repo v2026.12.11
  assert_failure
  assert_output "no release comes before v2026.12.11, so nothing it did not write itself names who may sign it: fatal: No names found"
}

@test "an image is checked only for the tag's whole commit" {
  run image v2026.12.11 0123456789ab
  assert_failure
  assert_output "give the tag's whole commit, not 0123456789ab"
}

@test "each way of running it takes its own arguments, and anything else is told how" {
  run main tag /repo
  assert_failure 2
  assert_line --partial "verify-release.sh tag <repo dir> <tag>"
  run main nothing
  assert_failure 2
}
