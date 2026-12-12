setup() {
  load ../../testing/unit
  SIGNERS="$BATS_TEST_TMPDIR/etc/release-signers"
  RELEASE_SIGNERS="$SIGNERS"
  under_test "$BATS_TEST_DIRNAME/../install-root.sh"
  RELEASE=v2026.12.11
  KEPT="$BATS_TEST_TMPDIR/kept"
  : > "$KEPT"
  TRUSTED="ssh-ed25519 AAAAtrusted koala"
  NAMED="$TRUSTED"$'\n'"# a comment"$'\n'"ssh-ed25519 AAAAstranger other"
  VERIFIED=yes
  fingerprint() { case "$1" in *AAAAtrusted*) echo "$TRUSTED_SIGNERS" ;; *AAAA*) echo SHA256:stranger ;; esac; }
  git() {
    case "$*" in
      "show refs/tags/"*) [ -n "$NAMED" ] || { echo "fatal: path not in tag"; return 128; }; printf '%s\n' "$NAMED" ;;
      *verify-tag*) [ "$VERIFIED" = yes ] || { echo "error: no signature found"; return 1; } ;;
    esac
  }
}

@test "a fresh root keeps only the keys the release names that this installer trusts" {
  run trusted_signers
  assert_success
  run cat "$KEPT"
  assert_output "$TRUSTED"
}

@test "a release that names no key this installer trusts is refused" {
  NAMED="ssh-ed25519 AAAAstranger other"
  run trusted_signers
  assert_failure
  assert_output "Refusing v2026.12.11: none of the keys it names is one this installer trusts (${TRUSTED_SIGNERS}). Get install-root.sh from a release signed by a key you trust."
}

@test "a release that names no signers at all is refused, saying what git said" {
  NAMED=""
  run trusted_signers
  assert_failure
  assert_output "Refusing v2026.12.11: it names no release signers (fatal: path not in tag)."
}

@test "a root that already trusts signers keeps them over the installer's own" {
  mkdir -p "$(dirname "$SIGNERS")"
  echo "ssh-ed25519 AAAAkept root" > "$SIGNERS"
  trusted_signers > "$BATS_TEST_TMPDIR/said"
  assert_equal "$DESCRIBED" "$SIGNERS"
  run cat "$KEPT"
  assert_output "ssh-ed25519 AAAAkept root"
}

@test "a release signed by a trusted key is installed, and its signers kept for every later release" {
  trusted_signers
  run signed_release
  assert_success
  assert_output "Root trusts releases signed by ${TRUSTED_SIGNERS}, from here on only through ${SIGNERS}."
  run cat "$SIGNERS"
  assert_output "$TRUSTED"
}

@test "a release not signed by a trusted key is refused, and nothing is trusted from it" {
  trusted_signers
  VERIFIED=no
  run signed_release
  assert_failure
  assert_output "Refusing v2026.12.11: it is not signed by one of the keys this installer trusts (${TRUSTED_SIGNERS}): error: no signature found"
  assert [ ! -f "$SIGNERS" ]
}

@test "only root installs root, and only on AlmaLinux" {
  id() { echo 1000; }
  run main
  assert_failure
  assert_output "Run this as root: sudo -i first"
  id() { echo 0; }
  command() { [ "$2" != dnf ] && builtin command "$@"; }
  run main
  assert_failure
  assert_output "Root runs on AlmaLinux 10 only, and this system has no dnf: install AlmaLinux 10 on the server and run this again. Nothing was changed."
}
