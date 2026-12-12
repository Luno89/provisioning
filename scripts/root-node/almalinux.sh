#!/usr/bin/env bash

system_of() {
  local release="$1"
  if [ ! -r "$release" ]; then
    echo "${release} cannot be read, so which system this is is unknown: root runs on AlmaLinux 10 only. Nothing was changed." >&2
    return 1
  fi
  ID=""
  VERSION_ID=""
  PRETTY_NAME=""
  . "$release"
  if [ "$ID" != almalinux ] || [ "${VERSION_ID%%.*}" != 10 ]; then
    echo "Root runs on AlmaLinux 10 only, and this is ${PRETTY_NAME:-${ID:-an unknown system} ${VERSION_ID}}: install AlmaLinux 10 on the server and run this again. Nothing was changed." >&2
    return 1
  fi
}

selinux_enforcing() {
  local mode
  mode="$(getenforce)"
  if [ "$mode" != Enforcing ]; then
    echo "SELinux is ${mode}, and root runs with it enforcing: set SELINUX=enforcing in /etc/selinux/config, reboot, and run this again. Nothing was changed." >&2
    return 1
  fi
}

main() {
  set -euo pipefail
  local release="${1:?almalinux.sh <the os-release file>}"
  system_of "$release"
  selinux_enforcing
  echo "${PRETTY_NAME}, SELinux enforcing"
}

if [[ "${BASH_SOURCE[0]}" == "$0" ]]; then main "$@"; fi
