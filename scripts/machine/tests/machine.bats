setup() {
  load ../../testing/unit
  __FETCHED__() { source "$BATS_TEST_DIRNAME/../../lib/fetched.sh"; }
  under_test "$BATS_TEST_DIRNAME/../machine.sh"
  fetched() { fake_fetched "$@"; }
  KOALA_URL=https://koala.example
  SHARE="$BATS_TEST_TMPDIR/share"
  NODE_DIR="$SHARE/node-v${NODE_VERSION}"
  AGENT_DIR="$SHARE/machine"
  mkdir -p "$BATS_TEST_TMPDIR/served"
}

serves() {
  printf '%s' "$2" > "$BATS_TEST_TMPDIR/served/$1"
}

fake_fetched() {
  local name="${1##*/}"
  echo "$1" >> "$BATS_TEST_TMPDIR/asked"
  [ -f "$BATS_TEST_TMPDIR/served/$name" ] || return 1
  cp "$BATS_TEST_TMPDIR/served/$name" "$2"
}

tarball_of() {
  local folder="$BATS_TEST_TMPDIR/packing/$1"
  mkdir -p "$(dirname "$folder/$2")"
  printf '%s' "$3" > "$folder/$2"
  tar -czf "$BATS_TEST_TMPDIR/served/$4" -C "$BATS_TEST_TMPDIR/packing" "$1"
  rm -rf "$BATS_TEST_TMPDIR/packing"
}

@test "the address Koala is reached at is the one given after --url, else the one it was served with" {
  url_of join-code
  assert_equal "$KOALA_URL" https://koala.example
  url_of --url https://other.example join-code
  assert_equal "$KOALA_URL" https://other.example
}

@test "each machine Koala runs on gets the Node.js build and checksum pinned for it" {
  platform_of Linux x86_64
  assert_equal "$platform-$sha" "linux-x64-$NODE_SHA256_LINUX_X64"
  platform_of Linux amd64
  assert_equal "$platform" linux-x64
  platform_of Linux aarch64
  assert_equal "$platform-$sha" "linux-arm64-$NODE_SHA256_LINUX_ARM64"
  platform_of Darwin arm64
  assert_equal "$platform-$sha" "darwin-arm64-$NODE_SHA256_DARWIN_ARM64"
  platform_of Darwin x86_64
  assert_equal "$platform-$sha" "darwin-x64-$NODE_SHA256_DARWIN_X64"
}

@test "a machine Koala does not run on is refused, naming what it is" {
  run platform_of FreeBSD amd64
  assert_failure
  assert_output --partial "this machine is FreeBSD amd64, which Koala's machine agent does not run on yet"
}

@test "Koala's own Node.js already in place is kept, and nothing is downloaded" {
  mkdir -p "$NODE_DIR/bin"
  printf '#!/bin/sh\n' > "$NODE_DIR/bin/node"
  chmod +x "$NODE_DIR/bin/node"
  run install_node
  assert_success
  assert [ ! -f "$BATS_TEST_TMPDIR/asked" ]
}

@test "a Node.js download that is not the pinned one is refused, and nothing is installed" {
  platform=linux-x64
  sha="$(printf 'something else' | sha256sum | cut -d' ' -f1)"
  tarball_of "node-v${NODE_VERSION}-linux-x64" bin/node 'the node' "node-v${NODE_VERSION}-linux-x64.tar.gz"
  run install_node
  assert_failure
  assert_output --partial "the Node.js download is not the one Koala pins (its sha256 differs); nothing was installed"
  assert [ ! -e "$NODE_DIR" ]
}

@test "the pinned Node.js is unpacked into Koala's own folder, leaving the person's own alone" {
  platform=linux-x64
  tarball_of "node-v${NODE_VERSION}-linux-x64" bin/node 'the node' "node-v${NODE_VERSION}-linux-x64.tar.gz"
  sha="$(sha256sum "$BATS_TEST_TMPDIR/served/node-v${NODE_VERSION}-linux-x64.tar.gz" | cut -d' ' -f1)"
  run install_node
  assert_success
  run cat "$NODE_DIR/bin/node"
  assert_output 'the node'
  run cat "$BATS_TEST_TMPDIR/asked"
  assert_output "https://nodejs.org/dist/v${NODE_VERSION}/node-v${NODE_VERSION}-linux-x64.tar.gz"
}

@test "a Node.js that cannot be downloaded is said so" {
  platform=linux-x64
  run install_node
  assert_failure
  assert_output --partial "could not download Node.js"
}

@test "which machine agent Koala serves is read from it, and its absence refused before anything is installed" {
  serves agent.tgz.sha256 "abc123  agent.tgz"
  agent_sha256
  assert_equal "$AGENT_SHA256" abc123
  serves agent.tgz.sha256 ""
  run agent_sha256
  assert_failure
  assert_output --partial "https://koala.example did not say which machine agent it serves; nothing was installed"
  rm "$BATS_TEST_TMPDIR/served/agent.tgz.sha256"
  run agent_sha256
  assert_failure
  assert_output --partial "https://koala.example did not say which machine agent it serves; nothing was installed"
}

@test "the machine agent already installed at the served checksum is kept, and nothing is downloaded" {
  mkdir -p "$AGENT_DIR"
  echo abc123 > "$AGENT_DIR/bundle.sha256"
  AGENT_SHA256=abc123
  run install_agent
  assert_success
  assert [ ! -f "$BATS_TEST_TMPDIR/asked" ]
}

@test "a machine agent that is not the one Koala built is refused, and the installed one stays" {
  mkdir -p "$AGENT_DIR"
  echo old > "$AGENT_DIR/bundle.sha256"
  serves agent.tgz 'not the bundle'
  AGENT_SHA256=abc123
  run install_agent
  assert_failure
  assert_output --partial "the machine agent Koala sent is not the one it built (its sha256 differs); nothing was installed"
  run cat "$AGENT_DIR/bundle.sha256"
  assert_output old
}

@test "a new machine agent replaces the old one only once its packages installed" {
  mkdir -p "$AGENT_DIR"
  echo old > "$AGENT_DIR/bundle.sha256"
  printf 'the agent' > "$BATS_TEST_TMPDIR/agent.mjs"
  tar -czf "$BATS_TEST_TMPDIR/served/agent.tgz" -C "$BATS_TEST_TMPDIR" agent.mjs
  AGENT_SHA256="$(sha256sum "$BATS_TEST_TMPDIR/served/agent.tgz" | cut -d' ' -f1)"
  npm() { echo "npm $* in ${PWD##*/}" >> "$BATS_TEST_TMPDIR/npm"; }
  run install_agent
  assert_success
  run cat "$AGENT_DIR/agent.mjs" "$AGENT_DIR/bundle.sha256" "$BATS_TEST_TMPDIR/npm"
  assert_output "the agent${AGENT_SHA256}
npm ci --omit=dev --ignore-scripts --no-audit --no-fund --prefer-offline --loglevel=error in machine.next"
}

@test "a machine agent whose packages do not install is refused, and the installed one stays" {
  mkdir -p "$AGENT_DIR"
  echo old > "$AGENT_DIR/bundle.sha256"
  printf 'the agent' > "$BATS_TEST_TMPDIR/agent.mjs"
  tar -czf "$BATS_TEST_TMPDIR/served/agent.tgz" -C "$BATS_TEST_TMPDIR" agent.mjs
  AGENT_SHA256="$(sha256sum "$BATS_TEST_TMPDIR/served/agent.tgz" | cut -d' ' -f1)"
  npm() { return 1; }
  run install_agent
  assert_failure
  assert_output --partial "the machine agent's packages could not be installed"
  run cat "$AGENT_DIR/bundle.sha256"
  assert_output old
}

@test "a machine without curl or tar is refused before anything is fetched" {
  have() { [ "$1" != curl ]; }
  run main
  assert_failure
  assert_output --partial "curl is needed"
  have() { [ "$1" != tar ]; }
  run main
  assert_failure
  assert_output --partial "tar is needed"
  assert [ ! -f "$BATS_TEST_TMPDIR/asked" ]
}
