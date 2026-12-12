setup() {
  load ../../testing/unit
  under_test "$BATS_TEST_DIRNAME/../lab-trust.sh"
  openssl() { [ "${CERTIFICATE:-yes}" = yes ]; }
  install() { echo "install $*"; }
  restorecon() { echo "restorecon $*"; }
  update-ca-trust() { echo "update-ca-trust $*"; }
}

@test "Caddy's own authority becomes a trust anchor of the lab host, labelled for SELinux" {
  run trust_authority /tmp/root.crt
  assert_success
  assert_output $'install -m 644 -o root -g root /tmp/root.crt /etc/pki/ca-trust/source/anchors/koala-lab.crt\nrestorecon /etc/pki/ca-trust/source/anchors/koala-lab.crt\nupdate-ca-trust extract'
}

@test "something that is not a certificate is refused, and the host's trust is left as it was" {
  CERTIFICATE=no
  run trust_authority /tmp/root.crt
  assert_failure
  assert_output "/tmp/root.crt is not a certificate, so this lab host's trust was left as it was"
}

@test "run without a certificate it says what it takes" {
  run main
  assert_failure
  assert_output --partial "lab-trust.sh takes the certificate of the authority Caddy made"
}
