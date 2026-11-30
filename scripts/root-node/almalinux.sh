#!/usr/bin/env bash
set -euo pipefail

release="${1:?almalinux.sh <the os-release file>}"
if [ ! -r "$release" ]; then
  echo "${release} cannot be read, so which system this is is unknown: root runs on AlmaLinux 10 only. Nothing was changed." >&2
  exit 1
fi
ID=""
VERSION_ID=""
PRETTY_NAME=""
. "$release"
if [ "$ID" != almalinux ] || [ "${VERSION_ID%%.*}" != 10 ]; then
  echo "Root runs on AlmaLinux 10 only, and this is ${PRETTY_NAME:-${ID:-an unknown system} ${VERSION_ID}}: install AlmaLinux 10 on the server and run this again. Nothing was changed." >&2
  exit 1
fi
mode="$(getenforce)"
if [ "$mode" != Enforcing ]; then
  echo "SELinux is ${mode}, and root runs with it enforcing: set SELINUX=enforcing in /etc/selinux/config, reboot, and run this again. Nothing was changed." >&2
  exit 1
fi
echo "${PRETTY_NAME}, SELinux enforcing"
