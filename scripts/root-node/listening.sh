#!/usr/bin/env bash

PRIVATE_PORTS="27017 7233 8233 9233 8080 9090 50443 2525 5000 5005 5006"
MESH_PORTS="5001"
PUBLIC_PORTS="22 443"
OWN_PORTS="3001 9465 9466 2019 8891 4317 4318 9216 9187"

passing_from() { cut -f1 /proc/sys/net/ipv4/ip_local_port_range; }

programs_in() {
  local pid
  while read -r pid; do cat "/proc/${pid}/comm" 2>/dev/null; done < "/sys/fs/cgroup$1/cgroup.procs" 2>/dev/null | sort -u | head -n 5 | paste -sd, - | sed 's/,/, /g'
}

holder_of() {
  case "$1" in
    ''|/) echo 'the system' ;;
    */docker-*.scope) echo 'a container' ;;
    /kubepods*) echo "a pod of root's cluster" ;;
    /user.slice/user-*) echo "a session of user $(printf '%s' "$1" | sed -E 's#^/user\.slice/user-([0-9]+)\.slice.*#\1#')" ;;
    *) basename "$1" ;;
  esac
}

unexpected_listeners() {
  local sockets kind at group port passing expected=" ${PUBLIC_PORTS} ${MESH_PORTS} ${PRIVATE_PORTS} ${OWN_PORTS} "
  sockets="$(ss -Hltnu --cgroup)" || return 1
  passing="$(passing_from)"
  while read -r kind _ _ _ at _ group; do
    [ -n "$at" ] || continue
    port="${at##*:}"
    group="${group#cgroup:}"
    case "$expected" in *" ${port} "*) continue ;; esac
    if [ "$port" -ge "$passing" ]; then
      [ "$kind" = tcp ] || continue
      case "$at" in 127.*|'[::1]'*|'[::ffff:127.'*|100.*|'[fd7a:'*) at="${at%:*} on a passing port" ;; esac
    fi
    printf 'listen\t%s %s by %s\tlistening\t%s\n' "$kind" "$at" "$(holder_of "$group")" "$([ -z "$group" ] || programs_in "$group")"
  done <<< "$sockets"
}

listening_on() {
  ss -ltnH "( sport = :$1 )" | awk '{print $4}'
}

listens_privately() {
  local mesh_ip="$1" port listening
  for port in $PRIVATE_PORTS; do
    listening="$(listening_on "$port")"
    if [ -n "$listening" ] && printf '%s\n' "$listening" | grep -qv '^127\.0\.0\.1:'; then
      echo "port ${port} is listening beyond 127.0.0.1 ($(printf '%s' "$listening" | paste -sd' ' -)); root's own services answer on loopback only" >&2
      return 1
    fi
  done
  for port in $MESH_PORTS; do
    listening="$(listening_on "$port")"
    if [ -n "$listening" ] && printf '%s\n' "$listening" | grep -qvxF "${mesh_ip}:${port}"; then
      echo "port ${port} is listening beyond root's mesh address ${mesh_ip} ($(printf '%s' "$listening" | paste -sd' ' -)); machines read root's registry over the mesh only" >&2
      return 1
    fi
  done
}
