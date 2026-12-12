setup() {
  load ../../testing/unit
  under_test "$BATS_TEST_DIRNAME/../backup-settings.sh"
  BACKUP_ENV="$BATS_TEST_TMPDIR/backup.env"
  unset BACKUP_REPOSITORY BACKUP_PASSWORD
}

@test "a backup setting is the process's own first, else the last line naming it in root's backup settings" {
  printf 'BACKUP_REPOSITORY=s3:one\nBACKUP_REPOSITORY=s3:two\n' > "$BACKUP_ENV"
  run backup_setting BACKUP_REPOSITORY
  assert_output s3:two
  BACKUP_REPOSITORY=s3:own
  run backup_setting BACKUP_REPOSITORY
  assert_output s3:own
}

@test "a setting named nowhere is empty, with or without the settings file" {
  run backup_setting BACKUP_PASSWORD
  assert_success
  assert_output ''
  printf 'BACKUP_REPOSITORY=s3:one\n' > "$BACKUP_ENV"
  run backup_setting BACKUP_PASSWORD
  assert_success
  assert_output ''
}

@test "backups are on once a repository is named" {
  run backups_on
  assert_failure
  printf 'BACKUP_REPOSITORY=s3:one\n' > "$BACKUP_ENV"
  run backups_on
  assert_success
}

@test "backup settings in a file every backup holds are refused, naming them and where they belong" {
  printf 'ROLE=root\nBACKUP_PASSWORD=p\nAWS_ACCESS_KEY_ID=k\n' > "$BATS_TEST_TMPDIR/.env"
  run backup_settings_apart "$BATS_TEST_TMPDIR/.env"
  assert_failure
  assert_output "${BATS_TEST_TMPDIR}/.env holds BACKUP_PASSWORD, AWS_ACCESS_KEY_ID, and every backup holds ${BATS_TEST_TMPDIR}/.env: move them to ${BACKUP_ENV}, root's alone and never backed up, so the password is not inside what it encrypts"
  printf 'ROLE=root\n' > "$BATS_TEST_TMPDIR/.env"
  run backup_settings_apart "$BATS_TEST_TMPDIR/.env"
  assert_success
  run backup_settings_apart "$BATS_TEST_TMPDIR/none"
  assert_success
}

@test "backup settings are stripped from a file, leaving the rest" {
  printf 'ROLE=root\nBACKUP_REPOSITORY=s3:one\nAWS_SECRET_ACCESS_KEY=s\nDOMAIN=x\n' > "$BATS_TEST_TMPDIR/.env"
  strip_backup_settings "$BATS_TEST_TMPDIR/.env"
  run cat "$BATS_TEST_TMPDIR/.env"
  assert_output $'ROLE=root\nDOMAIN=x'
}
