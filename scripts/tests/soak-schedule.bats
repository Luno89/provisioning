setup() {
  load ../testing/unit
  under_test "$BATS_TEST_DIRNAME/../soak-schedule.sh"
  REPO="$BATS_TEST_TMPDIR/repo"
  SOAKING="$BATS_TEST_TMPDIR/soak"
  UNITS="$BATS_TEST_TMPDIR/units"
  git init -q -b main "$REPO"
  git -C "$REPO" -c user.email=s@t -c user.name=s commit -q --allow-empty -m first
}

commit_on_main() {
  git -C "$REPO" -c user.email=s@t -c user.name=s commit -q --allow-empty -m "$1"
}

@test "the soak's units run it each night at 01:00 local, never making up a missed night at boot, from the repository's own script, with the PATH it was installed under" {
  run soak_units "$REPO" "$SOAKING" "$UNITS" "/usr/local/bin:/usr/bin"
  assert_success
  run cat "$UNITS/koala-soak.timer"
  assert_line 'OnCalendar=*-*-* 01:00:00'
  assert_line 'Persistent=false'
  assert_line 'WantedBy=timers.target'
  run cat "$UNITS/koala-soak.service"
  assert_line 'Type=oneshot'
  assert_line "ExecStart=/bin/bash ${REPO}/scripts/soak-schedule.sh run ${REPO} ${SOAKING}"
  assert_line 'Environment=PATH=/usr/local/bin:/usr/bin'
}

@test "the nightly service is a memory group the watchdog watches, so a memory shortage ends the soak and nothing beside it" {
  soak_units "$REPO" "$SOAKING" "$UNITS" "/usr/bin"
  run sed -n '/^\[Service\]$/,/^$/p' "$UNITS/koala-soak.service"
  assert_line 'ManagedOOMMemoryPressure=kill'
}

@test "the soak's checkout is a worktree of its own at the head of main, made when it is missing, leaving main's checkout as it was" {
  echo edit > "$REPO/unsaved"
  run soak_checkout "$REPO" "$SOAKING"
  assert_success
  [ "$(git -C "$SOAKING" rev-parse HEAD)" = "$(git -C "$REPO" rev-parse main)" ]
  [ "$(git -C "$REPO" rev-parse --abbrev-ref HEAD)" = main ]
  [ "$(cat "$REPO/unsaved")" = edit ]
  [ ! -e "$SOAKING/unsaved" ]
}

@test "the soak's checkout follows main to its newest commit each night, dropping anything left in it" {
  soak_checkout "$REPO" "$SOAKING"
  commit_on_main second
  echo stray > "$SOAKING/stray"
  run soak_checkout "$REPO" "$SOAKING"
  assert_success
  [ "$(git -C "$SOAKING" rev-parse HEAD)" = "$(git -C "$REPO" rev-parse main)" ]
  [ ! -e "$SOAKING/stray" ]
}

@test "a night's soak installs the head of main's packages and pinned binaries, then runs npm run soak in its own checkout, its output kept in a log there" {
  npm() { echo "npm $* in $PWD" >> "$BATS_TEST_TMPDIR/npm-calls"; echo "npm said $*"; }
  run soak_night "$REPO" "$SOAKING"
  assert_success
  run cat "$BATS_TEST_TMPDIR/npm-calls"
  assert_line --index 0 "npm ci in $SOAKING"
  assert_line --index 1 "npm run setup:binaries in $SOAKING"
  assert_line --index 2 "npm run soak in $SOAKING"
  run cat "$SOAKING"/tests/.vm-logs/soak-*.log
  assert_output --partial 'npm said run soak'
}

@test "a night's soak that fails ends failing, its log kept" {
  npm() { [ "$1" = ci ] && return 0; echo 'a suite failed'; return 1; }
  run soak_night "$REPO" "$SOAKING"
  assert_failure
  run cat "$SOAKING"/tests/.vm-logs/soak-*.log
  assert_output --partial 'a suite failed'
}

@test "installing writes the units where the person's systemd reads them and turns the timer on, starting no soak now" {
  systemctl() { echo "systemctl $*" >> "$BATS_TEST_TMPDIR/systemctl-calls"; }
  run soak_install "$REPO" "$SOAKING" "$UNITS"
  assert_success
  [ -f "$UNITS/koala-soak.timer" ]
  [ -f "$UNITS/koala-soak.service" ]
  run cat "$BATS_TEST_TMPDIR/systemctl-calls"
  assert_line --index 0 'systemctl --user daemon-reload'
  assert_line --index 1 'systemctl --user enable koala-soak.timer'
  assert_line --index 2 'systemctl --user start koala-soak.timer'
  refute_output --partial 'koala-soak.service'
}
