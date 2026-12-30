soak_units() {
  local repo="$1" soaking="$2" units="$3" path="$4"
  mkdir -p "$units"
  cat > "${units}/koala-soak.service" <<UNIT
[Unit]
Description=Koala: the soak, every live and VM suite on the head of main

[Service]
Type=oneshot
ManagedOOMMemoryPressure=kill
Environment=PATH=${path}
ExecStart=/bin/bash ${repo}/scripts/soak-schedule.sh run ${repo} ${soaking}
UNIT
  cat > "${units}/koala-soak.timer" <<UNIT
[Unit]
Description=Koala: the soak each night at 01:00

[Timer]
OnCalendar=*-*-* 01:00:00
Persistent=false

[Install]
WantedBy=timers.target
UNIT
}

soak_checkout() {
  local repo="$1" soaking="$2"
  if [ ! -e "${soaking}/.git" ]; then
    git -C "$repo" worktree prune
    git -C "$repo" worktree add -q --detach "$soaking" main
  else
    git -C "$soaking" checkout -q --detach --force main
  fi
  git -C "$soaking" clean -q -fd
}

soak_night() {
  local repo="$1" soaking="$2" log
  soak_checkout "$repo" "$soaking"
  mkdir -p "${soaking}/tests/.vm-logs"
  log="${soaking}/tests/.vm-logs/soak-$(date -u +%Y-%m-%dT%H-%M-%SZ).log"
  (cd "$soaking" && npm ci && npm run setup:binaries && npm run soak) > "$log" 2>&1
}

soak_install() {
  local repo="$1" soaking="$2" units="$3"
  soak_units "$repo" "$soaking" "$units" "$PATH"
  systemctl --user daemon-reload
  systemctl --user enable koala-soak.timer
  systemctl --user start koala-soak.timer
}

main() {
  set -euo pipefail
  local repo soaking
  case "${1:-}" in
    install)
      repo="$(dirname "$(git -C "$(dirname "$0")" rev-parse --path-format=absolute --git-common-dir)")"
      soaking="${KOALA_SOAK_CHECKOUT:-$(dirname "$repo")/koala-soak}"
      soak_install "$repo" "$soaking" "${XDG_CONFIG_HOME:-$HOME/.config}/systemd/user"
      echo "the soak runs each night at 01:00 on the head of main in ${soaking}, its logs in ${soaking}/tests/.vm-logs (systemctl --user list-timers koala-soak.timer)"
      echo "for it to run while you are signed out: loginctl enable-linger ${USER}"
      ;;
    run)
      soak_night "$2" "$3"
      ;;
    *)
      echo "usage: soak-schedule.sh install | run <repository> <soak checkout>" >&2
      return 2
      ;;
  esac
}

if [[ "${BASH_SOURCE[0]}" == "$0" ]]; then main "$@"; fi
