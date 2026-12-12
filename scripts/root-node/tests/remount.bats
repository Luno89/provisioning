setup() {
  load ../../testing/unit
  under_test "$BATS_TEST_DIRNAME/../remount.sh"
  docker() {
    case "$1" in
      ps) printf 'mongo\ncaddy\nmail\n' ;;
      inspect)
        case "${!#}" in
          mongo) printf '/var/lib/koala/data/mongo\n/etc/localtime\n' ;;
          caddy) printf '/var/lib/koala/data\n' ;;
          mail) printf '/var/lib/koala/database\n' ;;
        esac ;;
      restart) echo "restarted $2" >> "$BATS_TEST_TMPDIR/restarted" ;;
    esac
  }
}

@test "the containers that mount the data folder, or something in it, are restarted onto it, and no other" {
  remount_data_users /var/lib/koala/data/
  run cat "$BATS_TEST_TMPDIR/restarted"
  assert_output $'restarted mongo\nrestarted caddy'
}
