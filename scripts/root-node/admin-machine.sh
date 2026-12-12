#!/usr/bin/env bash

ADMIN_USER_FILE=/etc/koala/admin-user

root_user_id() {
  docker exec provisioning-headscale headscale users list -o json | node -e 'let s="";process.stdin.on("data",(d)=>s+=d).on("end",()=>{const u=JSON.parse(s).find((x)=>x.name==="platform-root");if(!u)process.exit(1);console.log(u.id)})'
}

admin_key() {
  docker exec provisioning-headscale headscale preauthkeys create --user "$1" --tags tag:admin --expiration 1h -o json | node -e 'let s="";process.stdin.on("data",(d)=>s+=d).on("end",()=>console.log(JSON.parse(s).key))'
}

main() {
  set -euo pipefail
  local name="${1:-}" mesh_domain root_mesh_ip admin user_id key
  [ -n "$name" ] || { echo "admin-machine.sh <a name for your computer>" >&2; exit 2; }
  [ "$(id -u)" -eq 0 ] || { echo "Run as root: this mints a key on root's own Headscale." >&2; exit 1; }
  mesh_domain="$(grep "^MESH_DOMAIN=" "${REPO_DIR:-/opt/nowrinkles}/.env" 2>/dev/null | cut -d= -f2- || true)"
  root_mesh_ip="$(tailscale ip -4 2>/dev/null | head -n1 || true)"
  [ -n "$mesh_domain" ] && [ -n "$root_mesh_ip" ] || { echo "root is not on its own mesh yet; run bootstrap.sh first" >&2; exit 1; }
  admin="$(cat "$ADMIN_USER_FILE" 2>/dev/null || echo "$SUDO_USER")"
  user_id="$(root_user_id)"
  key="$(admin_key "$user_id")"
  echo "On ${name}, within the hour (the key works once):"
  echo "  sudo tailscale up --login-server https://${mesh_domain} --hostname ${name} --authkey ${key}"
  echo "Then sign in over the mesh, and only then close SSH to the internet:"
  echo "  ssh ${admin}@${root_mesh_ip}"
  echo "  sudo bash ${REPO_DIR:-/opt/nowrinkles}/scripts/root-node/ssh-over-mesh.sh"
}

if [[ "${BASH_SOURCE[0]}" == "$0" ]]; then main "$@"; fi
