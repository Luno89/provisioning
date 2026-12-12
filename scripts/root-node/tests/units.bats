setup() {
  load ../../testing/unit
  REPO_DIR="$BATS_TEST_TMPDIR/repo"
  under_test "$BATS_TEST_DIRNAME/../units.sh"
  SYSTEMD="$BATS_TEST_TMPDIR/systemd"
  LAB_ANCHOR="$BATS_TEST_TMPDIR/koala-lab.crt"
  ADMIN_KUBECONFIG="$BATS_TEST_TMPDIR/admin-kubeconfig"
  BACKEND_KUBECONFIG="$BATS_TEST_TMPDIR/backend-kubeconfig"
  mkdir -p "$SYSTEMD" "$REPO_DIR/scripts/root-node" "$REPO_DIR/apps/backend"
  sed "s|^BACKUP_ENV=.*|BACKUP_ENV=$BATS_TEST_TMPDIR/backup.env|" "$BATS_TEST_DIRNAME/../backup-settings.sh" > "$REPO_DIR/scripts/root-node/backup-settings.sh"
  BACKUP_ENV="$BATS_TEST_TMPDIR/backup.env"
  CALLS="$BATS_TEST_TMPDIR/calls"
  systemctl() { echo "systemctl $*" >> "$CALLS"; }
  chown() { :; }
  getent() { echo "koala:x:987:"; }
}

@test "the koala group's id is named in root's compose settings once, following it when it changes" {
  printf 'DOMAIN=x\n' > "$REPO_DIR/.env"
  name_koala_group "$REPO_DIR/.env"
  getent() { echo "koala:x:990:"; }
  name_koala_group "$REPO_DIR/.env"
  run cat "$REPO_DIR/.env"
  assert_output $'DOMAIN=x\nKOALA_GID=990'
}

@test "without root's compose settings, or a koala group, the step stops saying why" {
  run name_koala_group "$REPO_DIR/.env"
  assert_failure
  assert_output --partial "${REPO_DIR}/.env, root's compose settings, is not there; bootstrap.sh writes it"
  printf 'DOMAIN=x\n' > "$REPO_DIR/.env"
  getent() { :; }
  run name_koala_group "$REPO_DIR/.env"
  assert_failure
  assert_output --partial "the koala group has no id; Caddy makes its admin socket for that group alone"
}

@test "the backend's unit trusts the lab's authority only on a lab" {
  service_units > /dev/null
  run grep -hc NODE_EXTRA_CA_CERTS "$SYSTEMD/nowrinkles.service" "$SYSTEMD/nowrinkles-workers.service"
  assert_output $'0\n0'
  touch "$LAB_ANCHOR"
  service_units > /dev/null
  run grep -h NODE_EXTRA_CA_CERTS "$SYSTEMD/nowrinkles.service" "$SYSTEMD/nowrinkles-workers.service"
  assert_output "Environment=NODE_EXTRA_CA_CERTS=${LAB_ANCHOR}
Environment=NODE_EXTRA_CA_CERTS=${LAB_ANCHOR}"
}

@test "a backup timer runs backup.sh from root's checkout on its schedule" {
  backup_timer koala-backup '*-*-* 03:30:00' backup
  run grep '^ExecStart=' "$SYSTEMD/koala-backup.service"
  assert_output "ExecStart=/bin/bash ${REPO_DIR}/scripts/root-node/backup.sh backup"
  run grep '^OnCalendar=' "$SYSTEMD/koala-backup.timer"
  assert_output 'OnCalendar=*-*-* 03:30:00'
}

@test "backups are turned on once a repository is set, and off with what to set when not" {
  run backups
  assert_success
  assert_output --partial "backups are off: set BACKUP_REPOSITORY, BACKUP_PASSWORD, AWS_ACCESS_KEY_ID and AWS_SECRET_ACCESS_KEY in ${BACKUP_ENV}"
  printf 'BACKUP_REPOSITORY=s3:one\n' > "$BACKUP_ENV"
  : > "$CALLS"
  run backups
  assert_success
  assert_output --partial "backups run nightly at 03:30 and are checked every Sunday"
  run grep 'timer' "$CALLS"
  assert_output 'systemctl enable --now koala-backup.timer koala-backup-check.timer'
}

@test "backup settings left in the backend's env stop the step, naming where they belong" {
  printf 'BACKUP_PASSWORD=p\n' > "$REPO_DIR/apps/backend/.env"
  run backups
  assert_failure
  assert_output --partial "holds BACKUP_PASSWORD, and every backup holds"
}

@test "without a cluster yet, the backend's cluster account waits for the next run" {
  run backend_kubeconfig
  assert_success
  assert_output --partial "there is no cluster yet, so the backend has no cluster account until this runs again"
}

a_cluster() {
  echo cluster > "$ADMIN_KUBECONFIG"
  mkdir -p "$REPO_DIR/bin"
  printf '#!/bin/sh\necho "$*" >> %s\n%s\n' "$BATS_TEST_TMPDIR/kubectl" "$1" > "$REPO_DIR/bin/kubectl"
  chmod +x "$REPO_DIR/bin/kubectl"
}

@test "the backend's token is waited for until the cluster writes it, and then given to the backend alone" {
  a_cluster 'case "$*" in *"get secret"*) printf %s dG9rZW4= ;; *"config view"*) echo https://127.0.0.1:6443 ;; esac'
  run backend_kubeconfig
  assert_success
  run grep -c 'wait secret/koala-backend-token --for=jsonpath={.data.token} --timeout=-1s' "$BATS_TEST_TMPDIR/kubectl"
  assert_output 1
  run grep 'token:' "$BACKEND_KUBECONFIG"
  assert_output '      token: token'
}

@test "a watch for the token that kubectl ends on its own clock is watched again, never given up" {
  a_cluster 'case "$*" in *wait*) [ -f '"$BATS_TEST_TMPDIR"'/waited ] && exit 0; touch '"$BATS_TEST_TMPDIR"'/waited; echo "error: timed out waiting for the condition on secrets/koala-backend-token" >&2; exit 1 ;; *"get secret"*) printf %s dG9rZW4= ;; esac'
  run backend_kubeconfig
  assert_success
  run grep -c 'wait secret/koala-backend-token' "$BATS_TEST_TMPDIR/kubectl"
  assert_output 2
}

@test "a token the cluster will never write ends the wait at once, saying why" {
  a_cluster 'case "$*" in *wait*) echo "Error from server (NotFound): secrets \"koala-backend-token\" not found" >&2; exit 1 ;; esac'
  run backend_kubeconfig
  assert_failure
  assert_output --partial "the cluster will give the koala-backend account no token: Error from server (NotFound): secrets \"koala-backend-token\" not found"
  assert [ ! -f "$BACKEND_KUBECONFIG" ]
}

@test "only root writes root's units" {
  id() { echo 1000; }
  run main
  assert_failure
  assert_output --partial "Run as root: this writes systemd units and makes the koala user."
}
