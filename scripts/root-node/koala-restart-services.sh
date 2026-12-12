#!/usr/bin/env bash

left_to_reboot() {
  case "$1" in
    docker.service|containerd.service|firewalld.service|k3s*.service|nowrinkles*.service|tailscaled.service|dnf-automatic*.service) return 0 ;;
  esac
  return 1
}

restart_on_new_libraries() {
  local units="$1" unit said failed=()
  while read -r unit; do
    [ -n "$unit" ] || continue
    left_to_reboot "$unit" && continue
    if [ "$(systemctl show -p RefuseManualStop --value "$unit")" = yes ]; then
      echo "${unit} refuses a manual restart, so it takes the new libraries at the next reboot"
    elif ! systemctl is-active --quiet "$unit"; then
      echo "${unit} is not running ($(systemctl show -p ActiveState --value "$unit")), so it is left as it is and takes the new libraries when it next starts"
    elif ! said="$(systemctl try-restart "$unit" 2>&1)"; then
      echo "${unit} did not restart: ${said}" >&2
      echo "${unit} is $(systemctl show -p ActiveState --value "$unit") ($(systemctl show -p Result --value "$unit")), so it may be down" >&2
      failed+=("$unit")
    fi
  done <<< "$units"
  if [ "${#failed[@]}" -gt 0 ]; then
    echo "${#failed[@]} service(s) on old libraries did not restart: ${failed[*]}; see journalctl -u for each" >&2
    return 1
  fi
}

main() {
  set -euo pipefail
  local units
  units="$(needs-restarting -s)"
  restart_on_new_libraries "$units"
}

if [[ "${BASH_SOURCE[0]}" == "$0" ]]; then main "$@"; fi
