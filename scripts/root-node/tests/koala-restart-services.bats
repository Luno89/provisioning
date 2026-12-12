setup() {
  load ../../testing/unit
  under_test "$BATS_TEST_DIRNAME/../koala-restart-services.sh"
  REFUSES=""
  STOPPED=""
  FAILS=""
  systemctl() {
    local unit="${!#}"
    case "$1 $2" in
      "show -p") case "$3" in
          RefuseManualStop) case " $REFUSES " in *" $unit "*) echo yes ;; *) echo no ;; esac ;;
          ActiveState) echo failed ;;
          Result) echo exit-code ;;
        esac ;;
      "is-active --quiet") case " $STOPPED " in *" $unit "*) return 3 ;; esac ;;
      "try-restart "*) case " $FAILS " in *" $unit "*) echo "Job failed" >&2; return 1 ;; esac; echo "restarted $unit" >> "$BATS_TEST_TMPDIR/restarted" ;;
    esac
  }
}

@test "the services Koala's own updates restart, or a reboot takes, are left alone" {
  for unit in docker.service containerd.service firewalld.service k3s-provisioning-lunorica.service nowrinkles.service nowrinkles-workers.service tailscaled.service dnf-automatic-install.service; do
    run left_to_reboot "$unit"
    assert_success
  done
  run left_to_reboot sshd.service
  assert_failure
}

@test "a running service on old libraries is restarted, and one Koala leaves alone is not" {
  run restart_on_new_libraries $'sshd.service\ndocker.service\n\nchronyd.service'
  assert_success
  run cat "$BATS_TEST_TMPDIR/restarted"
  assert_output $'restarted sshd.service\nrestarted chronyd.service'
}

@test "a service that refuses a manual restart, or is not running, is said so and left" {
  REFUSES=dbus-broker.service
  STOPPED=chronyd.service
  run restart_on_new_libraries $'dbus-broker.service\nchronyd.service'
  assert_success
  assert_output $'dbus-broker.service refuses a manual restart, so it takes the new libraries at the next reboot\nchronyd.service is not running (failed), so it is left as it is and takes the new libraries when it next starts'
}

@test "a service that did not restart fails the run, naming it and how it is now, after the rest were tried" {
  FAILS=sshd.service
  run restart_on_new_libraries $'sshd.service\nchronyd.service'
  assert_failure
  assert_line "sshd.service did not restart: Job failed"
  assert_line "sshd.service is failed (exit-code), so it may be down"
  assert_line "1 service(s) on old libraries did not restart: sshd.service; see journalctl -u for each"
  run cat "$BATS_TEST_TMPDIR/restarted"
  assert_output 'restarted chronyd.service'
}

@test "run, it restarts what needs-restarting names" {
  needs-restarting() { echo sshd.service; }
  run main
  assert_success
  run cat "$BATS_TEST_TMPDIR/restarted"
  assert_output 'restarted sshd.service'
}
