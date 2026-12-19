dev_compose_env() {
  local env="$1/.env"
  grep -qs '^MONGO_ROOT_PASSWORD=' "$env" && return 0
  ( umask 077; echo "MONGO_ROOT_PASSWORD=admin" >> "$env" )
}

dev_compose_remove() {
  local root="$1"
  shift
  (cd "$root" && npx tsx scripts/compose-remove.ts "$@")
}

dev_mongo_password() {
  dev_compose_env "$1"
  grep '^MONGO_ROOT_PASSWORD=' "$1/.env" | tail -n 1 | cut -d= -f2-
}
