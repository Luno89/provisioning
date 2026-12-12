setup() {
  load ../../testing/unit
  under_test "$BATS_TEST_DIRNAME/../admin-machine.sh"
  REPO_DIR="$BATS_TEST_TMPDIR/repo"
  mkdir -p "$REPO_DIR"
  printf 'MESH_DOMAIN=mesh.root.example\n' > "$REPO_DIR/.env"
  SUDO_USER=operator
  ADMIN_USER_FILE="$BATS_TEST_TMPDIR/admin-user"
  id() { echo 0; }
  tailscale() { echo 100.64.0.1; }
  root_user_id() { echo 7; }
  admin_key() { echo "key-for-$1"; }
}

@test "a name for the computer is asked for first" {
  run main
  assert_failure 2
  assert_output "admin-machine.sh <a name for your computer>"
}

@test "only root may mint a key on its own Headscale" {
  id() { echo 1000; }
  run main laptop
  assert_failure 1
  assert_output "Run as root: this mints a key on root's own Headscale."
}

@test "a root not yet on its own mesh is refused, pointing at bootstrap.sh" {
  tailscale() { return 1; }
  run main laptop
  assert_failure 1
  assert_output "root is not on its own mesh yet; run bootstrap.sh first"
  tailscale() { echo 100.64.0.1; }
  rm "$REPO_DIR/.env"
  run main laptop
  assert_output "root is not on its own mesh yet; run bootstrap.sh first"
}

@test "the computer joins with a one-hour admin key, then the operator signs in over the mesh before closing SSH" {
  run main laptop
  assert_success
  assert_line --index 1 "  sudo tailscale up --login-server https://mesh.root.example --hostname laptop --authkey key-for-7"
  assert_line --index 3 "  ssh operator@100.64.0.1"
  assert_line --index 4 "  sudo bash ${REPO_DIR}/scripts/root-node/ssh-over-mesh.sh"
}

@test "the admin root was installed for signs in, else whoever ran sudo" {
  echo admin > "$ADMIN_USER_FILE"
  run main laptop
  assert_line --index 3 "  ssh admin@100.64.0.1"
}

@test "no key is minted when root's own Headscale user cannot be found" {
  root_user_id() { return 1; }
  run main laptop
  assert_failure
  refute_output --partial "tailscale up"
}
