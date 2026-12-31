setup() {
  load ../../testing/unit
  under_test "$BATS_TEST_DIRNAME/../listening.sh"
  LISTENING=""
  listening_on() {
    local entry
    for entry in $LISTENING; do [ "${entry%%=*}" = "$1" ] && echo "${entry#*=}"; done
    return 0
  }
}

@test "root's own services on loopback and the registry on the mesh address pass" {
  LISTENING="27017=127.0.0.1:27017 7233=127.0.0.1:7233 5001=100.64.0.1:5001"
  run listens_privately 100.64.0.1
  assert_success
  assert_output ''
}

@test "a private port open beyond loopback is refused, naming it and where it listens" {
  LISTENING="27017=0.0.0.0:27017"
  run listens_privately 100.64.0.1
  assert_failure
  assert_output "port 27017 is listening beyond 127.0.0.1 (0.0.0.0:27017); root's own services answer on loopback only"
}

@test "the registry listening beyond the mesh address is refused" {
  LISTENING="5001=0.0.0.0:5001"
  run listens_privately 100.64.0.1
  assert_failure
  assert_output "port 5001 is listening beyond root's mesh address 100.64.0.1 (0.0.0.0:5001); machines read root's registry over the mesh only"
}

@test "a port nothing listens on passes" {
  run listens_privately 100.64.0.1
  assert_success
}

@test "what listens on a port is read from ss's local addresses" {
  unset -f listening_on
  source "$BATS_TEST_DIRNAME/../listening.sh"
  ss() { echo "ss $*" > "$BATS_TEST_TMPDIR/asked"; printf 'LISTEN 0 4096 127.0.0.1:27017 0.0.0.0:*\n'; }
  run listening_on 27017
  assert_output 127.0.0.1:27017
  run cat "$BATS_TEST_TMPDIR/asked"
  assert_output 'ss -ltnH ( sport = :27017 )'
}

listens() {
  LISTENS="$1"
  ss() { printf '%s\n' "$LISTENS"; }
  programs_in() { echo python3; }
  passing_from() { echo 32768; }
}

@test "every port Koala opens on root is expected, wherever its program runs" {
  local port said=""
  for port in $PUBLIC_PORTS $MESH_PORTS $PRIVATE_PORTS $OWN_PORTS; do said="${said}tcp LISTEN 0 128 *:${port} *:* cgroup:/system.slice/x.service"$'\n'; done
  listens "$said"
  run unexpected_listeners
  assert_success
  assert_output ''
}

@test "a port Koala does not open is named with what holds it" {
  listens $'tcp LISTEN 0 128 0.0.0.0:4444 0.0.0.0:* cgroup:/user.slice/user-1000.slice/session-3.scope\ntcp LISTEN 0 128 [::]:6443 [::]:* cgroup:/system.slice/k3s.service\nudp UNCONN 0 0 0.0.0.0:8472 0.0.0.0:* cgroup:/system.slice/docker-0123456789abcdef.scope\ntcp LISTEN 0 128 0.0.0.0:9100 0.0.0.0:* cgroup:/kubepods.slice/kubepods-pod1.slice/cri-1.scope\ntcp LISTEN 0 128 127.0.0.53%lo:53 0.0.0.0:*'
  run unexpected_listeners
  assert_success
  assert_output $'listen\ttcp 0.0.0.0:4444 by a session of user 1000\tlistening\tpython3
listen\ttcp [::]:6443 by k3s.service\tlistening\tpython3
listen\tudp 0.0.0.0:8472 by a container\tlistening\tpython3
listen\ttcp 0.0.0.0:9100 by a pod of root\'s cluster\tlistening\tpython3
listen\ttcp 127.0.0.53%lo:53 by the system\tlistening\t'
}

@test "a passing port on loopback or the mesh is known by what holds it, and one anywhere else by its number" {
  listens $'tcp LISTEN 0 128 127.0.0.1:40123 0.0.0.0:* cgroup:/system.slice/containerd.service\ntcp LISTEN 0 128 100.64.0.1:51234 0.0.0.0:* cgroup:/system.slice/tailscaled.service\ntcp LISTEN 0 128 0.0.0.0:40124 0.0.0.0:* cgroup:/system.slice/x.service\nudp UNCONN 0 0 0.0.0.0:41641 0.0.0.0:* cgroup:/system.slice/tailscaled.service'
  run unexpected_listeners
  assert_output $'listen\ttcp 127.0.0.1 on a passing port by containerd.service\tlistening\tpython3
listen\ttcp 100.64.0.1 on a passing port by tailscaled.service\tlistening\tpython3
listen\ttcp 0.0.0.0:40124 by x.service\tlistening\tpython3'
}

@test "sockets that cannot be read are never read as none" {
  ss() { echo 'no netlink' >&2; return 1; }
  run unexpected_listeners
  assert_failure
}
