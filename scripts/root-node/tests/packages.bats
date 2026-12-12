setup() {
  load ../../testing/unit
  under_test "$BATS_TEST_DIRNAME/../packages.sh"
  KEYS="$BATS_TEST_TMPDIR/keys"
  REPOS="$BATS_TEST_TMPDIR/repos"
  COSIGN="$BATS_TEST_TMPDIR/cosign"
  mkdir -p "$KEYS" "$REPOS"
  CALLS="$BATS_TEST_TMPDIR/calls"
  SERVED_KEY=AAAA
  primaries_of() { cat "$1"; }
  fetched() { echo "fetched $1" >> "$CALLS"; echo "$SERVED_KEY" > "$2"; }
  rpm() { echo "rpm $*" >> "$CALLS"; }
  install() { cp "$3" "$4"; }
}

@test "root runs on x86_64 and aarch64 alone" {
  arch_of x86_64
  assert_equal "$ARCH" amd64
  arch_of aarch64
  assert_equal "$ARCH" arm64
  run arch_of riscv64
  assert_failure
  assert_output --partial "root runs on x86_64 or aarch64, and this host is riscv64"
}

@test "a source's signing key is fetched and trusted only when it is the pinned key alone" {
  run dnf_source docker https://example/gpg AAAA "https://example/\$basearch" 0 99
  assert_success
  run cat "$KEYS/koala-docker.asc"
  assert_output AAAA
  run cat "$REPOS/koala-docker.repo"
  assert_output "[koala-docker]
name=docker, signed by AAAA
baseurl=https://example/\$basearch
enabled=1
gpgcheck=1
repo_gpgcheck=0
gpgkey=file://${KEYS}/koala-docker.asc
priority=99"
}

@test "a key that is not the pinned one, or holds another beside it, is refused and nothing is trusted" {
  SERVED_KEY=$'AAAA\nBBBB'
  run dnf_source docker https://example/gpg AAAA "https://example/x" 0 99
  assert_failure
  assert_output --partial "the docker signing key at https://example/gpg is not AAAA alone; refusing to trust it"
  assert [ ! -f "$KEYS/koala-docker.asc" ]
  assert [ ! -f "$REPOS/koala-docker.repo" ]
  run grep -c '^rpm --import' "$CALLS"
  assert_output 0
}

@test "a key already kept as pinned is not fetched again" {
  echo AAAA > "$KEYS/koala-docker.asc"
  dnf_source docker https://example/gpg AAAA "https://example/x" 0 99
  run grep -c '^fetched' "$CALLS"
  assert_output 0
}

@test "Node is installed when missing or older than the pinned major" {
  command() { [ "$2" != node ] && builtin command "$@"; }
  run node_wanted
  assert_success
  unset -f command
  node() { echo v20.1.0; }
  run node_wanted
  assert_success
  node() { echo v22.3.0; }
  run node_wanted
  assert_failure
}

@test "cosign is fetched only when it is not the pinned version, and kept only at its pinned checksum" {
  printf '#!/bin/sh\necho "GitVersion:    v%s"\n' "$COSIGN_VERSION" > "$COSIGN"
  chmod +x "$COSIGN"
  run cosign_pinned
  assert_success
  assert [ ! -f "$CALLS" ]
  printf '#!/bin/sh\necho "GitVersion:    v0.1"\n' > "$COSIGN"
  ARCH=amd64
  run cosign_pinned
  assert_failure
  assert_output --partial "cosign ${COSIGN_VERSION} does not match its pinned checksum"
  run cat "$CALLS"
  assert_output "fetched https://github.com/sigstore/cosign/releases/download/v${COSIGN_VERSION}/cosign-linux-amd64"
}

@test "only root installs root's packages" {
  id() { echo 1000; }
  run main
  assert_failure
  assert_output --partial "Run as root: this installs root's packages."
}
