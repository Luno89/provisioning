if [ -z "${KOALA_BATS_SUPPORT:-}" ] || [ -z "${KOALA_BATS_ASSERT:-}" ]; then
  echo "KOALA_BATS_SUPPORT and KOALA_BATS_ASSERT name bats-support and bats-assert; the unit tier sets them (npm run test:unit)" >&2
  return 1
fi
source "$KOALA_BATS_SUPPORT"
source "$KOALA_BATS_ASSERT"

under_test() {
  local script
  script="$(cd "$(dirname "$1")" && pwd)/$(basename "$1")"
  [ -f "$script" ] || { echo "under_test: ${script} is not there" >&2; return 1; }
  if [ -n "${COUPLING_SHELL_UNITS:-}" ]; then
    mkdir -p "$COUPLING_SHELL_UNITS"
    exec {KOALA_TRACE_FD}>>"$COUPLING_SHELL_UNITS/${BASHPID}-${BATS_SUITE_TEST_NUMBER}.trace"
    printf '#@@%s@@%s\n' "$BATS_TEST_FILENAME" "$script" >&"$KOALA_TRACE_FD"
    BASH_XTRACEFD="$KOALA_TRACE_FD"
    PS4='+@@${PWD}@@${BASH_SOURCE[0]-}@@${LINENO}@@ '
    set -x
  fi
  source "$script"
  local program
  for program in curl wget systemctl docker kubectl helm k3s dnf ssh sudo tailscale npm npx node openssl; do
    eval "${program}() { echo \"a unit test reached ${program} \$*; give it a fake in the test\" >&2; return 127; }"
  done
}

