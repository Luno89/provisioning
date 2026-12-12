setup() {
  load ../../testing/unit
  under_test "$BATS_TEST_DIRNAME/../k3s.sh"
  K3S_CONFIG_DIR="$BATS_TEST_TMPDIR/k3s.d"
  K3S_DATA_DIR="$BATS_TEST_TMPDIR/data"
  RUNNING=yes
  CALLS="$BATS_TEST_TMPDIR/calls"
  id() { echo 0; }
  bash() { echo "bash $*" >> "$CALLS"; }
  semanage() { case "$*" in "fcontext -l -C") ;; *) echo "semanage $*" >> "$CALLS" ;; esac; }
  restorecon() { echo "restorecon $*" >> "$CALLS"; }
  systemctl() {
    case "$1" in
      is-active) [ "$RUNNING" = yes ] ;;
      *) echo "systemctl $*" >> "$CALLS" ;;
    esac
  }
}

@test "a setting already written as wanted is left alone, and a changed one written and marked" {
  write_if_changed "$BATS_TEST_TMPDIR/a/setting.yaml" <<< "selinux: true"
  assert_equal "$CHANGED" 1
  CHANGED=0
  write_if_changed "$BATS_TEST_TMPDIR/a/setting.yaml" <<< "selinux: true"
  assert_equal "$CHANGED" 0
  write_if_changed "$BATS_TEST_TMPDIR/a/setting.yaml" <<< "selinux: false"
  assert_equal "$CHANGED" 1
  run cat "$BATS_TEST_TMPDIR/a/setting.yaml"
  assert_output "selinux: false"
}

@test "k3s answers on its node ports only on loopback and the mesh, and runs with SELinux" {
  k3s_settings
  run cat "$K3S_CONFIG_DIR/koala-node-ports.yaml" "$K3S_CONFIG_DIR/koala-selinux.yaml"
  assert_output $'kube-proxy-arg+:\n  - nodeport-addresses=127.0.0.1/32,100.64.0.0/10\nselinux: true'
}

@test "only root installs root's k3s" {
  id() { echo 1000; }
  run main
  assert_failure
  assert_output --partial "Run as root: this installs and configures root's k3s."
}

@test "a running k3s is stopped to take changed settings, and enabled to start with root" {
  run main
  assert_success
  assert_output --partial "k3s stopped to take its new settings; root's k3s step starts it again"
  run grep '^systemctl' "$CALLS"
  assert_output $'systemctl stop k3s-provisioning-lunorica.service\nsystemctl enable --quiet k3s-provisioning-lunorica.service'
}

@test "a k3s whose settings did not change keeps running" {
  k3s_settings
  CHANGED=0
  run main
  assert_success
  refute_output --partial "k3s stopped"
  run grep -c 'systemctl stop' "$CALLS"
  assert_output 0
}

@test "a k3s that could not be installed stops the step, saying so" {
  bash() { return 1; }
  run main
  assert_failure
  assert_output --partial "native k3s could not be installed"
}

@test "relabelling leaves the pods' and containerd's live folders alone" {
  mkdir -p "$K3S_DATA_DIR/agent/kubelet/pods" "$K3S_DATA_DIR/agent/containerd"
  install() { :; }
  label_k3s
  run grep "restorecon -R -e" "$CALLS"
  assert_output "restorecon -R -e ${K3S_DATA_DIR}/agent/kubelet/pods -e ${K3S_DATA_DIR}/agent/containerd ${K3S_DATA_DIR}"
}
