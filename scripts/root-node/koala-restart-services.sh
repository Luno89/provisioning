#!/usr/bin/env bash
set -euo pipefail
units="$(needs-restarting -s)"
failed=()
while read -r unit; do
  [ -n "$unit" ] || continue
  case "$unit" in
    docker.service|containerd.service|firewalld.service|k3s*.service|nowrinkles*.service|tailscaled.service|dnf-automatic*.service) continue ;;
  esac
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
  exit 1
fi
