setup() {
  load ../../testing/unit
  under_test "$BATS_TEST_DIRNAME/../restore.sh"
  BACKUP_ENV="$BATS_TEST_TMPDIR/backup.env"
  RESTORED="$BATS_TEST_TMPDIR/restored"
  STAGE=/stage
  ENV_FILE=/repo/apps/backend/.env
  COMPOSE_ENV=/repo/.env
  K3S_UNIT="$BATS_TEST_TMPDIR/k3s-provisioning-lunorica.service"
  unset BACKUP_REPOSITORY BACKUP_PASSWORD AWS_ACCESS_KEY_ID AWS_SECRET_ACCESS_KEY
  KIT=""
  CALLS="$BATS_TEST_TMPDIR/calls"
  install() { mkdir -p "${!#}"; }
  snapshot_holds() {
    local piece
    restic() {
      echo "restic $*" >> "$CALLS"
      mkdir -p "$RESTORED$STAGE" "$RESTORED/repo/apps/backend"
      for piece in $HOLDS; do echo data > "$RESTORED$STAGE/$piece"; done
      echo "DOMAIN=root.example" > "$RESTORED$COMPOSE_ENV"
      echo "ROLE=root" > "$RESTORED$ENV_FILE"
    }
  }
  HOLDS="mongo.archive.gz temporal.pgdump temporal_visibility.pgdump headscale.tar caddy-data.tar"
}

@test "it restores one snapshot, or the latest, with a recovery kit only when one is there" {
  run restore_arguments
  assert_failure
  assert_output --partial "usage: restore.sh <snapshot id | latest>"
  restore_arguments latest
  assert_equal "$SNAPSHOT/$KIT" "latest/"
  run restore_arguments abc123 --kit
  assert_failure
  run restore_arguments abc123 --kit "$BATS_TEST_TMPDIR/none.json"
  assert_failure
  assert_output --partial "there is no recovery kit at ${BATS_TEST_TMPDIR}/none.json"
  touch "$BATS_TEST_TMPDIR/kit.json"
  restore_arguments abc123 --kit "$BATS_TEST_TMPDIR/kit.json"
  assert_equal "$SNAPSHOT/$KIT" "abc123/${BATS_TEST_TMPDIR}/kit.json"
}

@test "a restore needs the repository and its password" {
  run repository_settings
  assert_failure
  assert_output --partial "set BACKUP_REPOSITORY, BACKUP_PASSWORD, AWS_ACCESS_KEY_ID and AWS_SECRET_ACCESS_KEY (here or in ${BACKUP_ENV}) to the repository to restore from"
  printf 'BACKUP_REPOSITORY=s3:one\n' > "$BACKUP_ENV"
  run repository_settings
  assert_failure
  assert_output --partial "BACKUP_PASSWORD is not set; without it the backup cannot be read"
}

@test "the latest snapshot is the newest with root's tag" {
  snapshot_holds
  SNAPSHOT=latest
  read_snapshot > /dev/null
  run cat "$CALLS"
  assert_output "restic restore latest --tag koala-root --target ${RESTORED}"
}

@test "a snapshot missing any store is refused before anything is changed" {
  HOLDS="mongo.archive.gz temporal.pgdump headscale.tar caddy-data.tar"
  snapshot_holds
  SNAPSHOT=abc123
  run read_snapshot
  assert_failure
  assert_output --partial "the backup has no temporal_visibility.pgdump; nothing was changed"
}

@test "a recovery kit for another root, or with other keys, is refused" {
  snapshot_holds
  SNAPSHOT=abc123
  read_snapshot > /dev/null
  KIT=kit.json
  kit_domain() { echo other.example; }
  run kit_matches
  assert_failure
  assert_output --partial "the recovery kit is for other.example, not the root this snapshot holds; nothing was changed"
  kit_domain() { echo root.example; }
  kit_differs() { echo ROOT_IDENTITY_KEY; return 1; }
  run kit_matches
  assert_failure
  assert_output --partial "the snapshot does not hold ROOT_IDENTITY_KEY as the recovery kit has them"
  kit_differs() { return 0; }
  run kit_matches
  assert_success
}

@test "k3s's node ports move to the mesh address the old root had" {
  printf 'ExecStart=k3s --kube-proxy-arg nodeport-addresses=127.0.0.1/32,100.64.0.7/32\n' > "$K3S_UNIT"
  systemctl() { echo "systemctl $*" >> "$CALLS"; }
  k3s_follows_mesh 100.64.0.7 100.64.0.2 > /dev/null
  run cat "$K3S_UNIT"
  assert_output 'ExecStart=k3s --kube-proxy-arg nodeport-addresses=127.0.0.1/32,100.64.0.2/32'
  run cat "$CALLS"
  assert_output $'systemctl daemon-reload\nsystemctl restart k3s-provisioning-lunorica.service'
}

@test "k3s is left alone when the mesh address did not change" {
  printf 'nodeport-addresses=127.0.0.1/32,100.64.0.2/32\n' > "$K3S_UNIT"
  systemctl() { echo "systemctl $*" >> "$CALLS"; }
  k3s_follows_mesh 100.64.0.2 100.64.0.2
  k3s_follows_mesh "" 100.64.0.2
  assert [ ! -f "$CALLS" ]
}

@test "the wait for the mesh ends once tailscale runs with an address" {
  systemctl() { :; }
  printf 'Starting 0\nRunning 0\nRunning 1\n' > "$BATS_TEST_TMPDIR/states"
  mesh_state() { local first; first="$(head -n1 "$BATS_TEST_TMPDIR/states")"; sed -i 1d "$BATS_TEST_TMPDIR/states"; echo "$first"; }
  sleep() { echo slept >> "$CALLS"; }
  run back_on_mesh
  assert_success
  run grep -c slept "$CALLS"
  assert_output 2
}

@test "a restored identity the mesh will not take ends the wait at once, saying what tailscale says" {
  systemctl() { :; }
  sleep() { echo slept >> "$CALLS"; }
  for says in NeedsLogin NeedsMachineAuth Stopped; do
    mesh_state() { echo "$says 0"; }
    run back_on_mesh
    assert_failure
    assert_output --partial "this host's restored mesh identity is not taken (tailscale says ${says})"
  done
  assert [ ! -f "$CALLS" ]
}

@test "tailscaled stopping ends the wait for the mesh" {
  systemctl() { return 3; }
  run back_on_mesh
  assert_failure
  assert_output --partial "tailscaled stopped before this host came back on the mesh as the old root"
}

@test "a backup without the host's mesh identity says how to join again" {
  run mesh_identity
  assert_success
  assert_output --partial "the backup holds no mesh identity for this host; run bootstrap.sh again to join the mesh as a new node"
}
