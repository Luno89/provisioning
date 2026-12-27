. "$(dirname "${BASH_SOURCE[0]}")/headscale-relay.sh"

dev_compose_env() {
  local env="$1/.env"
  grep -qs '^MONGO_ROOT_PASSWORD=' "$env" || ( umask 077; echo "MONGO_ROOT_PASSWORD=admin" >> "$env" )
  headscale_own_relay "$env" 127.0.0.1
}

dev_compose_remove() {
  local root="$1"
  shift
  (cd "$root" && npx tsx scripts/compose-remove.ts "$@")
}

dev_compose_empty() {
  dev_compose_remove "$1" "$1/docker-compose.temporal.yml" "$1/docker-compose.headscale.yml" "$1/docker-compose.mailpit.yml"
}

dev_mongo_password() {
  dev_compose_env "$1"
  grep '^MONGO_ROOT_PASSWORD=' "$1/.env" | tail -n 1 | cut -d= -f2-
}
