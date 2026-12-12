setup() {
  load ../../testing/unit
  under_test "$BATS_TEST_DIRNAME/../recovery-kit.sh"
  KIT="$BATS_TEST_TMPDIR/kit.json"
  KIT_SAYS="$BATS_TEST_TMPDIR/kit-says"
  kit_lines() {
    [ -f "$KIT_SAYS.$2" ] || { echo "${1} holds no ${2} settings; it was made while root had none" >&2; return 1; }
    cat "$KIT_SAYS.$2"
  }
}

@test "the kit's backup settings become root's backup settings, readable by root alone" {
  printf 'BACKUP_REPOSITORY=s3:one\nBACKUP_PASSWORD=p\n' > "$KIT_SAYS.backup"
  install() { if [ "$1" = -d ]; then mkdir -p "${!#}"; else : > "${!#}"; fi; }
  kit_backup_env "$KIT" "$BATS_TEST_TMPDIR/etc/backup.env"
  run cat "$BATS_TEST_TMPDIR/etc/backup.env"
  assert_output $'BACKUP_REPOSITORY=s3:one\nBACKUP_PASSWORD=p'
  assert [ ! -f "$BATS_TEST_TMPDIR/etc/backup.env.next" ]
}

@test "a kit without backup settings writes nothing" {
  run kit_backup_env "$KIT" "$BATS_TEST_TMPDIR/etc/backup.env"
  assert_failure
  assert [ ! -e "$BATS_TEST_TMPDIR/etc" ]
}

@test "settings that match the kit pass, and those that differ are named" {
  printf 'ROLE=root\nDOMAIN=root.example\n' > "$KIT_SAYS.settings"
  printf 'ROLE=root\nDOMAIN=root.example\n' > "$BATS_TEST_TMPDIR/.env"
  run kit_differs "$KIT" "$BATS_TEST_TMPDIR/.env"
  assert_success
  assert_output ''
  printf 'ROLE=root\nDOMAIN=other.example\n' > "$BATS_TEST_TMPDIR/.env"
  run kit_differs "$KIT" "$BATS_TEST_TMPDIR/.env"
  assert_failure
  assert_output 'DOMAIN'
  run kit_differs "$KIT" "$BATS_TEST_TMPDIR/none"
  assert_failure
  assert_output 'ROLE DOMAIN'
}
