setup() {
  load ../../testing/unit
  under_test "$BATS_TEST_DIRNAME/../backup.sh"
  source "$BATS_TEST_DIRNAME/../backup-settings.sh"
  BACKUP_ENV="$BATS_TEST_TMPDIR/backup.env"
  COMPOSE_ENV="$BATS_TEST_TMPDIR/.env"
  unset BACKUP_REPOSITORY BACKUP_PASSWORD AWS_ACCESS_KEY_ID AWS_SECRET_ACCESS_KEY RESTIC_PASSWORD
  CALLS="$BATS_TEST_TMPDIR/calls"
}

@test "backups need a repository and a password, each named when missing" {
  run repository_settings
  assert_failure
  assert_output --partial "backups are off: set BACKUP_REPOSITORY (s3:https://<endpoint>/<bucket>), BACKUP_PASSWORD, AWS_ACCESS_KEY_ID and AWS_SECRET_ACCESS_KEY in ${BACKUP_ENV}, root's alone"
  printf 'BACKUP_REPOSITORY=s3:one\n' > "$BACKUP_ENV"
  run repository_settings
  assert_failure
  assert_output --partial "BACKUP_PASSWORD is not set; restic encrypts every backup with it, and without it nothing can be restored"
}

@test "restic is handed the repository, its password and the bucket's keys" {
  printf 'BACKUP_REPOSITORY=s3:one\nBACKUP_PASSWORD=p\nAWS_ACCESS_KEY_ID=k\nAWS_SECRET_ACCESS_KEY=s\n' > "$BACKUP_ENV"
  repository_settings
  assert_equal "$RESTIC_REPOSITORY $RESTIC_PASSWORD $AWS_ACCESS_KEY_ID $AWS_SECRET_ACCESS_KEY" "s3:one p k s"
}

@test "an open repository is used, a missing one made, and one that cannot be opened is never replaced" {
  BACKUP_REPOSITORY=s3:one
  restic() { echo "restic $*" >> "$CALLS"; }
  run open_repository
  assert_success
  restic() { echo "restic $*" >> "$CALLS"; [ "$1" = init ]; }
  run open_repository
  assert_failure
  restic() { case "$1" in cat) return 10 ;; init) echo "restic init" >> "$CALLS" ;; esac; }
  : > "$CALLS"
  run open_repository
  assert_success
  assert_output --partial "made the backup repository at s3:one, where restic found none"
  restic() { case "$1" in cat) echo "Fatal: wrong password" >&2; return 12 ;; init) echo "restic init" >> "$CALLS" ;; esac; }
  : > "$CALLS"
  run open_repository
  assert_failure
  assert_output --partial "restic could not open the backup repository at s3:one (exit 12): Fatal: wrong password; nothing is made in its place"
  run cat "$CALLS"
  assert_output ''
}

@test "a bucket that does not exist yet is no repository, so restic makes it; any other failure to open is refused" {
  BACKUP_REPOSITORY=s3:http://minio:9000/koala-backup
  restic() {
    case "$1" in
      cat) printf 'Stat(<config/>) returned error, retrying after 625ms: Stat: The specified bucket does not exist\nFatal: unable to open config file: Stat: The specified bucket does not exist\nIs there a repository at the following location?\ns3:http://minio:9000/koala-backup\n' >&2; return 1 ;;
      init) echo "restic init" >> "$CALLS" ;;
    esac
  }
  : > "$CALLS"
  run open_repository
  assert_success
  assert_output --partial "made the backup repository at s3:http://minio:9000/koala-backup, where restic found none"
  run cat "$CALLS"
  assert_output 'restic init'
  restic() {
    case "$1" in
      cat) printf 'Fatal: unable to open config file: Stat: The specified bucket does not exist.\n' >&2; return 1 ;;
      init) echo "restic init" >> "$CALLS" ;;
    esac
  }
  : > "$CALLS"
  run open_repository
  assert_success
  run cat "$CALLS"
  assert_output 'restic init'
  for answer in 'Fatal: unable to open config file: Stat: Access Denied.' 'Fatal: unable to open config file: Stat: dial tcp 10.0.2.2:9000: connect: connection refused' 'Fatal: unable to open config file: Stat: The specified bucket does not exist; then something else'; do
    restic() {
      case "$1" in
        cat) echo "$answer" >&2; return 1 ;;
        init) echo "restic init" >> "$CALLS" ;;
      esac
    }
    : > "$CALLS"
    run open_repository
    assert_failure
    assert_output --partial "restic could not open the backup repository at s3:http://minio:9000/koala-backup (exit 1): ${answer}; nothing is made in its place"
    run cat "$CALLS"
    assert_output ''
  done
}

@test "every store must be here before anything is backed up" {
  docker() { case "$1" in ps) [ "$4" = label=com.docker.compose.service=mongodb ] && echo mongo ;; inspect) return 0 ;; esac; return 0; }
  run stores_here
  assert_failure
  assert_output --partial "Temporal's Postgres container is not here"
  docker() { case "$1" in ps) echo one ;; inspect) [ "$2" != nowrinkles-caddy ] ;; esac; }
  run stores_here
  assert_failure
  assert_output --partial "Caddy's container is not here"
  docker() { case "$1" in ps) echo one ;; esac; return 0; }
  printf 'DOMAIN=x\n' > "$COMPOSE_ENV"
  run stores_here
  assert_failure
  assert_output --partial "${COMPOSE_ENV} has no MONGO_ROOT_PASSWORD"
}

@test "Headscale is started again after its copy, and a start that fails is said" {
  docker() { echo "docker $*" >> "$CALLS"; }
  copy_headscale "$BATS_TEST_TMPDIR" > /dev/null
  assert_equal "$HEADSCALE_STOPPED" 0
  run grep -c 'docker start provisioning-headscale' "$CALLS"
  assert_output 1
  HEADSCALE_STOPPED=1
  docker() { echo "no such container" >&2; return 1; }
  run restart_headscale
  assert_failure
  assert_output --partial "Headscale did not start again after the backup: no such container; the private network takes no new machines until it does"
}

@test "the last backup's time is written whole for the collector to read" {
  record_success "$BATS_TEST_TMPDIR/metrics" 1796000000
  run grep -o '"asInt":"1796000000","timeUnixNano":"1796000000000000000"' "$BATS_TEST_TMPDIR/metrics/backup.json"
  assert_success
  assert [ ! -f "$BATS_TEST_TMPDIR/metrics/.backup.json.next" ]
}

@test "only root backs root up, and only with restic in place" {
  id() { echo 1000; }
  run main
  assert_failure
  assert_output --partial "Run as root: this reads every store root keeps."
  id() { echo 0; }
  RESTIC="$BATS_TEST_TMPDIR/none"
  run main
  assert_failure
  assert_output --partial "restic is not at ${BATS_TEST_TMPDIR}/none"
}
