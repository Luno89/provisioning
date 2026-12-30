setup() {
  load ../../testing/unit
  under_test "$BATS_TEST_DIRNAME/../cdktf-bindings.sh"
  INFRA="$BATS_TEST_TMPDIR/repo/packages/cdktf-infra"
  mkdir -p "$INFRA/.gen/providers/kubernetes"
  providers_of() { printf '%s\n' 'hashicorp/kubernetes@~>2.38' 'hashicorp/helm@~>3.1' integrations/github@6.0; }
  node() { echo '{}'; }
  TERRAFORM=/bin/terraform
  CDKTF=cdktf_writes
  cdktf_writes() {
    local name
    for name in ${WRITES:-helm github}; do mkdir -p ".gen/providers/$name"; done
  }
}

@test "a provider's bindings are named by its name without its source or version" {
  run binding_of 'hashicorp/kubernetes@~>2.38'
  assert_output kubernetes
  run binding_of random
  assert_output random
}

@test "the bindings missing are those of the providers with no folder of their own" {
  missing_bindings "$INFRA"
  assert_equal "${missing[*]}" "hashicorp/helm@~>3.1 integrations/github@6.0"
}

@test "missing bindings are generated apart and copied in beside the ones already there" {
  missing_bindings "$INFRA"
  run generate_bindings "$INFRA"
  assert_success
  assert_output $'the checkout has no CDKTF bindings for hashicorp/helm@~>3.1 integrations/github@6.0; generating them\nCDKTF bindings generated for hashicorp/helm@~>3.1 integrations/github@6.0'
  assert [ -d "$INFRA/.gen/providers/helm" ]
  assert [ -d "$INFRA/.gen/providers/github" ]
  assert [ -d "$INFRA/.gen/providers/kubernetes" ]
}

@test "generating bindings reports to nobody and asks nobody for a newer version" {
  cdktf_writes() {
    mkdir -p .gen/providers/helm .gen/providers/github
    echo "checkpoint off: $(printenv CHECKPOINT_DISABLE), version check off: $(printenv DISABLE_VERSION_CHECK)" > "$BATS_TEST_TMPDIR/told"
  }
  missing_bindings "$INFRA"
  run generate_bindings "$INFRA"
  assert_success
  run cat "$BATS_TEST_TMPDIR/told"
  assert_output "checkpoint off: 1, version check off: true"
}

@test "a provider cdktf get wrote nothing for fails the step, and nothing is copied in" {
  missing_bindings "$INFRA"
  WRITES=helm
  run generate_bindings "$INFRA"
  assert_failure
  assert_line "cdktf get wrote no bindings for integrations/github@6.0"
  assert [ ! -d "$INFRA/.gen/providers/helm" ]
}

@test "a checkout whose bindings are all there is left as it is" {
  providers_of() { echo 'hashicorp/kubernetes@~>2.38'; }
  mkdir -p "$BATS_TEST_TMPDIR/repo/node_modules/.bin"
  CDKTF="$BATS_TEST_TMPDIR/repo/node_modules/.bin/cdktf"
  printf '#!/bin/sh\nexit 1\n' > "$CDKTF"
  chmod +x "$CDKTF"
  run main "$BATS_TEST_TMPDIR/repo"
  assert_success
  assert_output ''
}

@test "a checkout without cdktf is refused, saying to install its packages" {
  unset CDKTF
  run main "$BATS_TEST_TMPDIR/repo"
  assert_failure
  assert_output "no cdktf at ${BATS_TEST_TMPDIR}/repo/node_modules/.bin/cdktf; run npm ci in ${BATS_TEST_TMPDIR}/repo first"
}
