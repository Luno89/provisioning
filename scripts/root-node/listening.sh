#!/usr/bin/env bash

PRIVATE_PORTS="27017 7233 8233 9233 8080 9090 50443 2525 5000 5005 5006"
MESH_PORTS="5001"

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
