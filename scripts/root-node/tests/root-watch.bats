setup() {
  load ../../testing/unit
  WATCH_DIR="$BATS_TEST_TMPDIR/watch"
  HOST="$BATS_TEST_TMPDIR/host"
  REPO_DIR="$BATS_TEST_TMPDIR/repo"
  METRICS_FILE="$BATS_TEST_TMPDIR/root-watch.json"
  UPDATING="$BATS_TEST_TMPDIR/updating"
  WATCH_MAIL_TO=ann@example.com
  WATCH_MAIL_FROM=alerts@koala.example
  WATCH_SMTP=127.0.0.1:2525
  WATCH_NAME=app.koala.example
  under_test "$BATS_TEST_DIRNAME/../root-watch.sh"
  : > "$METRICS_FILE"
  watch_folders
  AT=1767000000
}

entry() {
  printf '{"__CURSOR":"s=1;i=%s","__REALTIME_TIMESTAMP":"%s000000","SYSLOG_IDENTIFIER":"%s","MESSAGE":"%s"}' "$2" "$2" "$1" "$3"
}

queued() { cat "$WATCH_DIR"/queue/* 2>/dev/null; }
how_many() { find "$WATCH_DIR/queue" -type f | wc -l; }

@test "a sign-in over SSH is told with who, from where and which key, once however often the journal is read again" {
  local line
  line="$(entry sshd-session "$AT" 'Accepted publickey for luno from 203.0.113.9 port 52100 ssh2: ED25519 SHA256:abcDEF123')"
  heard "$line"
  heard "$line"
  assert_equal "$(how_many)" 1
  run queued
  assert_output --partial 'luno signed in to root over SSH from 203.0.113.9'
  assert_output --partial 'With the ED25519 key SHA256:abcDEF123.'
  mv "$WATCH_DIR"/queue/* "$WATCH_DIR/sent/"
  heard "$line"
  assert_equal "$(how_many)" 0
}

@test "the watch goes on from the last line it read, kept on disk" {
  heard "$(entry sshd "$AT" 'Server listening on 0.0.0.0 port 22.')"
  run cat "$WATCH_DIR/cursor"
  assert_output "s=1;i=${AT}"
}

@test "each use of sudo is told with who, as whom and the program, never what it was given" {
  heard "$(entry sudo "$AT" '    luno : TTY=pts\/0 ; PWD=\/home\/luno ; USER=root ; ENV=TOKEN=hunter2 ; COMMAND=\/usr\/bin\/curl -H \"Authorization: hunter2\" x COMMAND=\/bin\/true')"
  run queued
  assert_output --partial 'luno used sudo on root to run /usr/bin/curl as root'
  refute_output --partial hunter2
  refute_output --partial /bin/true
}

@test "a sudo that was refused says so" {
  heard "$(entry sudo "$AT" 'eve : user NOT in sudoers ; TTY=pts\/1 ; PWD=\/ ; USER=root ; COMMAND=\/bin\/sh')"
  run queued
  assert_output --partial 'eve was refused sudo on root (user NOT in sudoers) to run /bin/sh as root'
}

@test "what else sshd and sudo say is told to nobody" {
  heard "$(entry sudo "$AT" 'pam_unix(sudo:session): session opened for user root(uid=0) by luno(uid=1000)')"
  heard "$(entry sshd "$AT" 'Received disconnect from 203.0.113.9 port 52100:11: disconnected by user')"
  assert_equal "$(how_many)" 0
}

@test "a line the journal keeps as bytes is read all the same" {
  heard '{"__CURSOR":"s=1;i=9","__REALTIME_TIMESTAMP":"1767000000000000","SYSLOG_IDENTIFIER":"sudo","MESSAGE":[101,118,101,32,58,32,84,84,89,61,112,32,59,32,85,83,69,82,61,114,111,111,116,32,59,32,67,79,77,77,65,78,68,61,47,98,105,110,47,115,104,27]}'
  run queued
  assert_output --partial 'eve used sudo on root to run /bin/sh? as root'
}

refused_attempts() {
  local n
  for n in $(seq "$1"); do heard "$(entry sshd-session "$((AT + n))" "Invalid user admin from 198.51.100.$((n % 3)) port 4000")"; done
}

@test "a few refused sign-ins are told to nobody, a burst of them once, and its end once with how many there were" {
  refused_attempts 19
  assert_equal "$(how_many)" 0
  refused_attempts 60
  assert_equal "$(how_many)" 1
  run queued
  assert_output --partial 'Someone keeps trying to sign in to root over SSH and is refused'
  assert_output --partial 198.51.100.2
  assert_output --partial admin
  pulse "$((AT + 600))"
  assert_equal "$(how_many)" 1
  pulse "$((AT + 60 + 3601))"
  assert_equal "$(how_many)" 2
  run queued
  assert_output --partial 'The refused sign-ins to root over SSH stopped: 79 attempts from 3 addresses'
  pulse "$((AT + 9000))"
  assert_equal "$(how_many)" 2
}

@test "refused sign-ins far apart are no burst" {
  local n
  for n in $(seq 40); do heard "$(entry sshd-session "$((AT + n * 60))" 'User root from 198.51.100.7 not allowed because not listed in AllowUsers')"; done
  assert_equal "$(how_many)" 0
}

known_and_now() {
  printf "$1" > "$WATCH_DIR/known"
  printf "$2" > "$BATS_TEST_TMPDIR/now"
  state_now() { cat "$BATS_TEST_TMPDIR/now"; }
}

@test "a difference from the known state is told once, and again only when it comes back after going" {
  known_and_now 'user\tann\tuid 1\t\n' 'user\tann\tuid 1\t\nuser\teve\tuid 0\t\n'
  check "$AT"
  assert_equal "$(how_many)" 1
  run queued
  assert_output --partial 'Root changed: a new user, eve (uid 0)'
  check "$((AT + 300))"
  assert_equal "$(how_many)" 1
  printf 'user\tann\tuid 1\t\n' > "$BATS_TEST_TMPDIR/now"
  check "$((AT + 600))"
  printf 'user\tann\tuid 1\t\nuser\teve\tuid 0\t\n' > "$BATS_TEST_TMPDIR/now"
  check "$((AT + 900))"
  assert_equal "$(how_many)" 2
}

@test "a program that opens and closes the same port is told once, and one that stops listening is not told" {
  known_and_now 'listen\ttcp 0.0.0.0:22 by sshd.service\tlistening\t\n' 'listen\ttcp 0.0.0.0:4444 by the session of uid 1000\tlistening\tpython3\n'
  check "$AT"
  run queued
  assert_output --partial 'something new listens on tcp 0.0.0.0:4444 by the session of uid 1000 (python3)'
  refute_output --partial 0.0.0.0:22
  : > "$BATS_TEST_TMPDIR/now"
  check "$((AT + 300))"
  printf 'listen\ttcp 0.0.0.0:4444 by the session of uid 1000\tlistening\tpython3\n' > "$BATS_TEST_TMPDIR/now"
  check "$((AT + 600))"
  assert_equal "$(how_many)" 1
}

@test "several differences found together are one message naming each" {
  known_and_now 'sudoers\t/etc/sudoers\taaa\t\nselinux\tmode\tEnforcing\t\nunit\tcrond.service\tenabled\t\n' 'sudoers\t/etc/sudoers\tbbb\t\nselinux\tmode\tPermissive\t\nkey\t/home/ann/.ssh/authorized_keys SHA256:new\tccc\t\n'
  check "$AT"
  assert_equal "$(how_many)" 1
  run queued
  assert_output --partial 'Root changed in 4 ways'
  assert_output --partial 'the sudo rules in /etc/sudoers changed'
  assert_output --partial 'SELinux went from Enforcing to Permissive'
  assert_output --partial 'a new SSH key in /home/ann/.ssh/authorized_keys: SHA256:new'
  assert_output --partial 'crond.service no longer starts by itself'
  refute_output --partial bbb
}

@test "a part of root that cannot be read is told as that, never as everything in it gone" {
  known_and_now 'firewall\tzone public\tservices: https\t\nuser\tann\tuid 1\t\n' 'user\tann\tuid 1\t\nunreadable\tfirewall\tFirewallD is not running\t\n'
  check "$AT"
  run queued
  assert_output --partial 'Root changed: the firewall could not be read (FirewallD is not running)'
}

@test "a part that could not be read when root's state was recorded is recorded once it can be, saying so, and watched from there" {
  known_and_now 'unreadable\tfirewall\tFirewallD is not running\t\nuser\tann\tuid 1\t\n' 'user\tann\tuid 1\t\nfirewall\tzone public\tservices: https\t\n'
  check "$AT"
  assert_equal "$(how_many)" 1
  run queued
  assert_output --partial 'Root is watched in full again: the firewall can be read, and is recorded as it is now'
  printf 'user\tann\tuid 1\t\nfirewall\tzone public\tservices: https ftp\t\n' > "$BATS_TEST_TMPDIR/now"
  check "$((AT + 300))"
  run queued
  assert_output --partial "Root changed: the firewall's zone public changed from \"services: https\" to \"services: https ftp\""
}

@test "a part that cannot be read while root's state is recorded keeps what was known of it" {
  known_and_now 'firewall\tzone public\tservices: https\t\nunit\tone.service\tenabled\t\n' 'unreadable\tfirewall\tFirewallD is not running\t\nunit\ttwo.service\tenabled\t\n'
  record "$AT"
  run cat "$WATCH_DIR/known"
  assert_output $'firewall\tzone public\tservices: https\t\nunit\ttwo.service\tenabled\t'
}

@test "while root updates itself only people, keys and sudo rules are told, and what the update changed is recorded once it ends" {
  known_and_now 'unit\told.service\tenabled\t\n' 'unit\tnew.service\tenabled\t\nuser\teve\tuid 0\t\n'
  update_runs() { return 0; }
  check "$AT"
  run queued
  assert_output --partial 'a new user, eve (uid 0)'
  refute_output --partial new.service
  update_runs() { return 1; }
  record "$((AT + 60))"
  check "$((AT + 300))"
  assert_equal "$(how_many)" 1
  run cat "$WATCH_DIR/known"
  assert_output --partial new.service
}

@test "a person, key or sudo rule changed during an update is told even when the update ends before a check" {
  known_and_now 'unit\told.service\tenabled\t\n' 'unit\tnew.service\tenabled\t\nkey\t/root/.ssh/authorized_keys SHA256:x\tccc\t\n'
  record "$AT"
  assert_equal "$(how_many)" 1
  run queued
  assert_output --partial 'a new SSH key in /root/.ssh/authorized_keys: SHA256:x'
  refute_output --partial new.service
}

@test "an update is running only while the update.sh that said so lives" {
  run update_runs
  assert_failure
  echo 999999999 > "$UPDATING"
  run update_runs
  assert_failure
  echo "$$" > "$UPDATING"
  run update_runs
  assert_failure
  command_of() { echo 'bash /tmp/x/update.sh v2026.12.30'; }
  run update_runs
  assert_success
}

@test "the first state is recorded once root's backend has started since the watch was installed, and the operator is told what root has" {
  printf 'user\tann\tuid 1\t\nkey\t/home/ann/.ssh/authorized_keys SHA256:k\tccc\t\nlisten\ttcp *:6443 by k3s.service\tlistening\t\n' > "$BATS_TEST_TMPDIR/now"
  state_now() { cat "$BATS_TEST_TMPDIR/now"; }
  backend_started_since_install() { return 1; }
  check "$AT"
  assert [ ! -f "$WATCH_DIR/known" ]
  assert_equal "$(how_many)" 0
  backend_started_since_install() { return 0; }
  check "$((AT + 300))"
  assert [ -f "$WATCH_DIR/known" ]
  run queued
  assert_output --partial 'Root is watched from now on'
  assert_output --partial '/home/ann/.ssh/authorized_keys SHA256:k'
  assert_output --partial 'tcp *:6443 by k3s.service'
}

@test "each user's keys are read by fingerprint, and a changed option is a changed key" {
  mkdir -p "$HOST/etc" "$HOST/home/ann/.ssh" "$BATS_TEST_TMPDIR/k"
  printf 'root:x:0:0::/root:/bin/bash\nann:x:1000:1000::/home/ann:/bin/bash\n' > "$HOST/etc/passwd"
  printf 'root:x:0:\nwheel:x:10:ann\n' > "$HOST/etc/group"
  command ssh-keygen -q -t ed25519 -N '' -C 'ann secret-comment' -f "$BATS_TEST_TMPDIR/k/id"
  { echo '# mine'; cat "$BATS_TEST_TMPDIR/k/id.pub"; } > "$HOST/home/ann/.ssh/authorized_keys"
  local print before
  print="$(command ssh-keygen -lf "$BATS_TEST_TMPDIR/k/id.pub" | awk '{print $2}')"
  run people
  assert_output --partial $'user\tann\tuid 1000, group 1000, home /home/ann, shell /bin/bash'
  assert_output --partial $'group\twheel\tgid 10, members ann'
  run keys
  assert_output --partial $'key\t/home/ann/.ssh/authorized_keys '"$print"
  refute_output --partial secret-comment
  refute_output --partial AAAA
  assert_equal "${#lines[@]}" 1
  before="$output"
  printf 'command="/bin/sh" %s\n' "$(cat "$BATS_TEST_TMPDIR/k/id.pub")" > "$HOST/home/ann/.ssh/authorized_keys"
  run keys
  assert_output --partial "$print"
  assert [ "$output" != "$before" ]
}

@test "files are known by path and checksum, wherever they are" {
  mkdir -p "$HOST/etc/sudoers.d" "$HOST/etc/ssh/sshd_config.d" "$HOST/etc/cron.d"
  echo one > "$HOST/etc/sudoers"
  echo two > "$HOST/etc/sudoers.d/90-x"
  echo three > "$HOST/etc/cron.d/job"
  run watched_files
  assert_output --partial $'sudoers\t/etc/sudoers.d/90-x\t27dd8ed44a83ff94d557f9fd0412ed5a8cbca69ea04922d88c01184a07300a5a'
  assert_output --partial $'cron\t/etc/cron.d/job\t'
  refute_output --partial "$HOST"
}

the_release() {
  mkdir -p "$REPO_DIR"
  command git -C "$REPO_DIR" init -q
  echo a > "$REPO_DIR/kept.txt"
  echo b > "$REPO_DIR/changed.txt"
  echo c > "$REPO_DIR/gone.txt"
  command git -C "$REPO_DIR" add .
  command git -C "$REPO_DIR" -c user.name=t -c user.email=t@example.com commit -qm one
}

@test "the installed release's files are held to the release's own checksums, whatever git's index says" {
  the_release
  run release_files
  assert_equal "${#lines[@]}" 1
  assert_output --partial $'release\tcheckout\t'
  echo x > "$REPO_DIR/changed.txt"
  command git -C "$REPO_DIR" update-index --assume-unchanged changed.txt
  rm "$REPO_DIR/gone.txt"
  echo new > "$REPO_DIR/planted.sh"
  run release_files
  assert_output --partial $'release-file\tchanged.txt\t'
  assert_output --partial $'release-file\tgone.txt\tmissing'
  assert_output --partial $'release-file\tplanted.sh\tnot in the release'
  refute_output --partial kept.txt
}

@test "a route Caddy serves that Koala did not write is named, and Koala's own are not" {
  mkdir -p "$REPO_DIR/apps/backend/data/caddy/instances"
  printf '@instance_ann host ann.people.example\nhandle @instance_ann {\n\treverse_proxy 100.64.0.7:30320 {\n\t\ttransport http {\n\t\t\tread_timeout 0\n\t\t\twrite_timeout 0\n\t\t}\n\t}\n}\n' > "$REPO_DIR/apps/backend/data/caddy/instances/ann.caddy"
  run caddy_routes
  assert_success
  assert_output ''
  printf 'handle /x {\n\treverse_proxy 203.0.113.5:80 {\n\t}\n}\n' > "$REPO_DIR/apps/backend/data/caddy/instances/eve.caddy"
  run caddy_routes
  assert_output --partial $'caddy\tapps/backend/data/caddy/instances/eve.caddy\t'
  refute_output --partial 203.0.113.5
}

@test "the firewall is read zone by zone, without the interfaces containers come and go with" {
  firewall-cmd() {
    case "$1" in
      --list-all-zones) printf 'public (default, active)\n  target: default\n  interfaces: eth0 veth1\n  services: https ssh\n  ports: \n\ntrusted\n  target: ACCEPT\n  interfaces: \n\n' ;;
      --list-all-policies) printf 'koala-mesh-pods (active)\n  priority: -1\n\n' ;;
      --get-default-zone) echo public ;;
    esac
  }
  mkdir -p "$HOST/etc/firewalld"
  run firewall
  assert_success
  assert_line --partial $'firewall\tzone public\ttarget: default; services: https ssh'
  assert_line --partial $'firewall\tpolicy koala-mesh-pods\tpriority: -1'
  assert_line --partial $'firewall\tdefault zone\tpublic'
  refute_output --partial veth1
}

@test "a firewall that does not answer is a part that cannot be read, saying why" {
  firewall-cmd() { echo 'FirewallD is not running' >&2; return 252; }
  run part firewall firewall
  assert_success
  assert_output $'unreadable\tfirewall\tFirewallD is not running\t'
}

@test "mail that cannot be sent stays queued, and is sent whole in one message once it can" {
  event ssh "$AT" one 'luno signed in to root over SSH from 203.0.113.9' $'With a key.\n.hidden line'
  event sudo "$((AT + 1))" two 'luno used sudo on root' 'Body two'
  smtp_open() { SAID='nothing answers at 127.0.0.1:2525'; return 1; }
  run send
  assert_failure
  assert_output --partial 'nothing answers at 127.0.0.1:2525'
  assert_equal "$(how_many)" 2
  smtp_open() { exec {SMTP}>"$BATS_TEST_TMPDIR/sent-mail"; }
  smtp_heard() { return 0; }
  send
  assert_equal "$(how_many)" 0
  run cat "$BATS_TEST_TMPDIR/sent-mail"
  assert_output --partial $'MAIL FROM:<alerts@koala.example>\r'
  assert_output --partial $'RCPT TO:<ann@example.com>\r'
  assert_output --partial $'Subject: app.koala.example: 2 things happened on root\r'
  assert_output --partial 'luno signed in to root over SSH from 203.0.113.9'
  assert_output --partial 'Body two'
  assert_output --partial '..hidden line'
}

@test "a server that refuses the message leaves it queued, with what it said" {
  event ssh "$AT" one 'one' 'body'
  smtp_open() { exec {SMTP}>/dev/null; }
  smtp_heard() { SAID='554 no'; [ "$1" != 250 ]; }
  run send
  assert_failure
  assert_output --partial '554 no'
  assert_equal "$(how_many)" 1
}

@test "nothing queued sends nothing" {
  smtp_open() { echo opened; }
  run send
  assert_success
  refute_output --partial opened
}

@test "the watch says when each part of it last ran, when something last happened and how long its mail has waited" {
  event ssh "$AT" one 'one' 'body'
  known_and_now '' ''
  check "$((AT + 1000))"
  pulse "$((AT + 1000))"
  run node_reads "$METRICS_FILE"
  assert_line "koala_root_watch_last_seen_seconds check $((AT + 1000))"
  assert_line "koala_root_watch_last_seen_seconds journal $((AT + 1000))"
  assert_line "koala_root_watch_event_seconds ssh ${AT}"
  assert_line 'koala_root_watch_mail_waiting_seconds  1000'
}

node_reads() {
  command node -e '
    const read = JSON.parse(require("fs").readFileSync(process.argv[1], "utf8"));
    for (const metric of read.resourceMetrics[0].scopeMetrics[0].metrics) for (const point of metric.gauge.dataPoints) console.log(metric.name, point.attributes?.[0]?.value.stringValue ?? "", point.asInt);
  ' "$1"
}
