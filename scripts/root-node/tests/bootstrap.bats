setup() {
  load ../../testing/unit
  unset ROOT_TLS INGRESS_DOMAIN CERTIFICATES
  DOMAIN=root.example
  under_test "$BATS_TEST_DIRNAME/../bootstrap.sh"
  ENV_FILE="$BATS_TEST_TMPDIR/backend.env"
  COMPOSE_ENV="$BATS_TEST_TMPDIR/compose.env"
  SIGNERS="$BATS_TEST_TMPDIR/release-signers"
  SYSTEMD="$BATS_TEST_TMPDIR/systemd"
  mkdir -p "$SYSTEMD"
  CALLS="$BATS_TEST_TMPDIR/calls"
  install() { if [ "$1" = -d ]; then mkdir -p "${!#}"; else cp "${@: -2:1}" "${!#}" 2>/dev/null || : > "${!#}"; fi; }
  openssl() { printf '%064d\n' 7; }
}

@test "a registered domain is its last two labels" {
  run registered app.root.example
  assert_output root.example
}

@test "ROOT_TLS is refused, naming what replaced it" {
  ROOT_TLS=cloudflare
  run wanted_settings
  assert_failure
  assert_output --partial "ROOT_TLS is no longer read; set CERTIFICATES=internal (a lab) or CERTIFICATES=acme instead"
}

@test "certificates are acme or internal, and nothing else" {
  CERTIFICATES=selfsigned
  run wanted_settings
  assert_failure
  assert_output --partial "CERTIFICATES is acme (Let's Encrypt, proved over the people's domain's DNS provider) or internal"
}

@test "people's addresses default to nowrinkles.app on a real root and to root's own domain in a lab" {
  bash() { echo 0; }
  wanted_settings
  assert_equal "$CERTIFICATES $LAB $INGRESS_DOMAIN" "acme 0 nowrinkles.app"
  unset INGRESS_DOMAIN
  CERTIFICATES=internal
  DOMAIN=koala.internal
  bash() { echo 1; }
  wanted_settings
  assert_equal "$LAB $INGRESS_DOMAIN" "1 koala.internal"
}

@test "people's addresses under root's own registered domain are refused on a real root" {
  bash() { echo 0; }
  INGRESS_DOMAIN=people.root.example
  run wanted_settings
  assert_failure
  assert_output --partial "INGRESS_DOMAIN (people.root.example) must be a different registered domain from DOMAIN (root.example)"
}

@test "a lab's names must resolve to this host" {
  INGRESS_DOMAIN=koala.internal
  hostname() { echo "10.0.0.5 172.17.0.1"; }
  getent() { echo "10.0.0.5 STREAM $2"; }
  run lab_names_here
  assert_success
  assert_line --partial "app.root.example → 10.0.0.5 (this host)"
  getent() { echo "10.0.0.9 STREAM $2"; }
  run lab_names_here
  assert_failure
  assert_output --partial "app.root.example resolves to 10.0.0.9, which is not an address of this host"
  getent() { :; }
  run lab_names_here
  assert_failure
  assert_output --partial "app.root.example does not resolve on this host. A lab has no public DNS"
}

@test "a real root without release signers is refused, and a lab takes its checkout's own" {
  LAB=0
  run release_signers
  assert_failure
  assert_output --partial "root trusts no release signers: ${SIGNERS} is missing. Install root with install-root.sh"
  LAB=1
  cd "$BATS_TEST_TMPDIR"
  mkdir -p scripts/root-node
  echo "ssh-ed25519 AAAA lab" > scripts/root-node/release-signers
  bash() { echo SHA256:lab; }
  run release_signers
  assert_success
  assert_output --partial "a lab trusts the release signers its checkout names: SHA256:lab"
  run cat "$SIGNERS"
  assert_output "ssh-ed25519 AAAA lab"
}

@test "a real root moves onto its newest release only once a trusted key signed it" {
  LAB=0
  git() { case "$1" in tag) echo v2026.12.11 ;; *) echo "git $*" >> "$CALLS" ;; esac; }
  bash() { return 1; }
  run signed_release
  assert_failure
  assert_output --partial "v2026.12.11 is not signed by a key in ${SIGNERS}"
  assert [ ! -f "$CALLS" ]
  bash() { :; }
  run signed_release
  assert_success
  run cat "$CALLS"
  assert_output "git checkout -q --detach v2026.12.11"
  git() { :; }
  run signed_release
  assert_failure
  assert_output --partial "there is no release tag yet; make one with npm run release"
}

@test "the platform keys are made once and kept after" {
  platform_keys > /dev/null
  cp "$ENV_FILE" "$BATS_TEST_TMPDIR/first"
  run platform_keys
  assert_line --partial "DATA_KEY kept"
  assert_line --partial "ROOT_APP_SIGNING_KEY kept"
  run diff "$BATS_TEST_TMPDIR/first" "$ENV_FILE"
  assert_success
  run grep -c -E '^(SESSION_KEY|DATA_KEY|PAYLOAD_KEY|EGRESS_KEY|TEMPORAL_KEY|ROOT_IDENTITY_KEY|ROOT_APP_SIGNING_KEY|ADMIN_SETUP_CODE|ROLE|NODE_ENV)=.' "$ENV_FILE"
  assert_output 10
}

@test "a key named with no value, or too short to be one, is made again in its place" {
  printf 'SESSION_KEY=short\nROOT_IDENTITY_KEY=\nROOT_APP_SIGNING_KEY=\nADMIN_SETUP_CODE=\n' > "$ENV_FILE"
  run platform_keys
  assert_line --partial "SESSION_KEY generated"
  assert_line --partial "ROOT_APP_SIGNING_KEY generated"
  for name in SESSION_KEY ROOT_IDENTITY_KEY ROOT_APP_SIGNING_KEY ADMIN_SETUP_CODE; do
    run grep -c "^${name}=" "$ENV_FILE"
    assert_output 1
    run grep -cE "^${name}=.+$" "$ENV_FILE"
    assert_output 1
  done
}

@test "a setting is replaced where it is, else added" {
  printf 'A=1\n' > "$ENV_FILE"
  set_env A 2
  set_env B 3
  run cat "$ENV_FILE"
  assert_output $'A=2\nB=3'
}

@test "root's compose settings name its domains, and its Mongo password is made once" {
  INGRESS_DOMAIN=people.example
  APP_DOMAIN=app.root.example
  MESH_DOMAIN=mesh.root.example
  ACME_EMAIL=me@root.example
  compose_settings > /dev/null
  first="$MONGO_ROOT_PASSWORD"
  DOMAIN=other.example
  compose_settings > /dev/null
  assert_equal "$MONGO_ROOT_PASSWORD" "$first"
  run grep -E '^(DOMAIN|INGRESS_DOMAIN|PLATFORM_BIND)=' "$COMPOSE_ENV"
  assert_output $'PLATFORM_BIND=127.0.0.1\nDOMAIN=other.example\nINGRESS_DOMAIN=people.example'
}

@test "the wait for the mesh address ends once it answers" {
  MESH_DOMAIN=mesh.root.example
  printf '7\n7\n0\n' > "$BATS_TEST_TMPDIR/answers"
  curl() { local code; code="$(head -n1 "$BATS_TEST_TMPDIR/answers")"; sed -i 1d "$BATS_TEST_TMPDIR/answers"; return "$code"; }
  docker() { echo true; }
  sleep() { echo slept >> "$CALLS"; }
  run mesh_answers
  assert_success
  run grep -c slept "$CALLS"
  assert_output 2
}

@test "the wait for the mesh address ends at once when Caddy or Headscale is not running, saying which" {
  MESH_DOMAIN=mesh.root.example
  curl() { return 7; }
  sleep() { echo slept >> "$CALLS"; }
  docker() { [ "${!#}" = provisioning-headscale ] && echo true || echo false; }
  mesh_answers || true
  assert_equal "$MESH_SILENT" "Caddy is not running (docker logs nowrinkles-caddy, and /var/log/koala-caddy/caddy.log)"
  docker() { [ "${!#}" = nowrinkles-caddy ] && echo true || echo false; }
  run mesh_answers
  assert_failure
  assert [ ! -f "$CALLS" ]
}

@test "the wait for the mail server's DKIM key ends at once when the mail server stopped" {
  docker() { case "$1" in exec) return 1 ;; inspect) echo false ;; esac; }
  sleep() { echo slept >> "$CALLS"; }
  run mail_setup
  assert_failure
  assert_output --partial "the mail server stopped before it made its DKIM key: docker logs nowrinkles-mail says why"
  assert [ ! -f "$CALLS" ]
}

@test "a real root follows published releases every hour, and a lab is told to update by hand" {
  systemctl() { echo "systemctl $*" >> "$CALLS"; }
  REPO_DIR=/opt/nowrinkles
  LAB=1
  run release_watch
  assert_output --partial "a lab follows no published releases: update it with update.sh"
  assert [ ! -f "$SYSTEMD/koala-release-watch.timer" ]
  LAB=0
  release_watch > /dev/null
  run grep '^ExecStart=' "$SYSTEMD/koala-release-watch.service"
  assert_output "ExecStart=/bin/bash /opt/nowrinkles/scripts/root-node/release-watch.sh"
  run grep '^OnUnitActiveSec=' "$SYSTEMD/koala-release-watch.timer"
  assert_output 'OnUnitActiveSec=1h'
}

@test "the next steps name the setup code, and how a lab and a real root publish their first image" {
  printf 'ADMIN_SETUP_CODE=abc123\n' > "$ENV_FILE"
  LAB=1
  run next_steps
  assert_success
  assert_line "       abc123"
  assert_line --partial "Publish the first instance image:  bash scripts/root-node/update.sh"
  LAB=0
  run next_steps
  assert_success
  assert_line --partial "bash scripts/root-node/release-watch.sh   (the newest signed release"
  assert_line --partial "systemctl start koala-release-watch.timer"
}

@test "only root bootstraps root" {
  id() { echo 1000; }
  run main
  assert_failure
  assert_output --partial "Run as root — this installs packages and writes systemd units."
}

@test "a lab's Headscale keeps its embedded DERP with no external URL, and a real root uses Tailscale's public DERP map, idempotently" {
  REPO_DIR="$BATS_TEST_TMPDIR/repo"
  mkdir -p "$REPO_DIR/headscale/config"
  cp "$BATS_TEST_DIRNAME/../../../headscale/config/config.yaml" "$REPO_DIR/headscale/config/config.yaml"
  MESH_DOMAIN=mesh.koala.internal
  PUBLIC_IP=10.0.2.15
  LAB=1
  run headscale_settings
  assert_success
  run grep '^server_url:' "$REPO_DIR/headscale/config/config.yaml"
  assert_output "server_url: https://mesh.koala.internal"
  run grep '^    enabled:' "$REPO_DIR/headscale/config/config.yaml"
  assert_output "    enabled: true"
  run grep '^    ipv4:' "$REPO_DIR/headscale/config/config.yaml"
  assert_output "    ipv4: 10.0.2.15"
  run grep '^  urls:' "$REPO_DIR/headscale/config/config.yaml"
  assert_output "  urls: []"
  run grep '^  auto_update_enabled:' "$REPO_DIR/headscale/config/config.yaml"
  assert_output "  auto_update_enabled: false"

  MESH_DOMAIN=mesh.nowrinkles.dev
  PUBLIC_IP=203.0.113.10
  LAB=0
  run headscale_settings
  assert_success
  cp "$REPO_DIR/headscale/config/config.yaml" "$BATS_TEST_TMPDIR/prod-once"
  run headscale_settings
  assert_success
  run diff "$BATS_TEST_TMPDIR/prod-once" "$REPO_DIR/headscale/config/config.yaml"
  assert_success
  run grep '^server_url:' "$REPO_DIR/headscale/config/config.yaml"
  assert_output "server_url: https://mesh.nowrinkles.dev"
  run grep '^    enabled:' "$REPO_DIR/headscale/config/config.yaml"
  assert_output "    enabled: false"
  run grep '^  urls:' "$REPO_DIR/headscale/config/config.yaml"
  assert_output '  urls: ["https://controlplane.tailscale.com/derpmap/default"]'
  run grep '^  auto_update_enabled:' "$REPO_DIR/headscale/config/config.yaml"
  assert_output "  auto_update_enabled: true"
}
