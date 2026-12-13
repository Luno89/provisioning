#!/usr/bin/env bash

REPO_DIR="${REPO_DIR:-/opt/nowrinkles}"
ENV_FILE="$REPO_DIR/apps/backend/.env"
COMPOSE_ENV="$REPO_DIR/.env"
STAGE=/var/lib/koala-backup/stage
TAG=koala-root
HEADSCALE=provisioning-headscale
CADDY=nowrinkles-caddy
MAIL=nowrinkles-mail
METRICS_DIR=/var/lib/koala-backup/metrics
RESTIC=/usr/local/bin/restic

GREEN='\033[0;32m'; RED='\033[0;31m'; NC='\033[0m'
ok()  { echo -e "  ${GREEN}✅${NC} $1"; }
die() { echo -e "  ${RED}❌${NC} $1" >&2; exit 1; }

restic() { "$RESTIC" "$@"; }

restart_headscale() {
  [ "$HEADSCALE_STOPPED" = 1 ] || return 0
  local said
  if said="$(docker start "$HEADSCALE" 2>&1 >/dev/null)"; then
    HEADSCALE_STOPPED=0
    return 0
  fi
  die "Headscale did not start again after the backup: ${said}; the private network takes no new machines until it does"
}

copy_headscale() {
  HEADSCALE_STOPPED=1
  docker stop "$HEADSCALE" >/dev/null
  docker cp "$HEADSCALE:/var/lib/headscale" - > "$1/headscale.tar"
  restart_headscale
  ok "Headscale's database and noise key copied while it was stopped"
}

record_success() {
  local dir="$1" at="$2"
  install -d -m 755 "$dir"
  printf '{"resourceMetrics":[{"resource":{"attributes":[{"key":"service.name","value":{"stringValue":"koala-backup"}}]},"scopeMetrics":[{"scope":{"name":"koala-root-backup"},"metrics":[{"name":"koala_root_backup_last_success_seconds","description":"When root last made a backup, in unix seconds","gauge":{"dataPoints":[{"asInt":"%s","timeUnixNano":"%s000000000"}]}}]}]}]}\n' "$at" "$at" > "$dir/.backup.json.next"
  chmod 644 "$dir/.backup.json.next"
  mv -f "$dir/.backup.json.next" "$dir/backup.json"
}

repository_settings() {
  BACKUP_REPOSITORY="$(backup_setting BACKUP_REPOSITORY)"
  [ -n "$BACKUP_REPOSITORY" ] || die "backups are off: set BACKUP_REPOSITORY (s3:https://<endpoint>/<bucket>), BACKUP_PASSWORD, AWS_ACCESS_KEY_ID and AWS_SECRET_ACCESS_KEY in ${BACKUP_ENV}, root's alone"
  RESTIC_PASSWORD="$(backup_setting BACKUP_PASSWORD)"
  [ -n "$RESTIC_PASSWORD" ] || die "BACKUP_PASSWORD is not set; restic encrypts every backup with it, and without it nothing can be restored"
  export RESTIC_REPOSITORY="$BACKUP_REPOSITORY" RESTIC_PASSWORD
  AWS_ACCESS_KEY_ID="$(backup_setting AWS_ACCESS_KEY_ID)"; AWS_SECRET_ACCESS_KEY="$(backup_setting AWS_SECRET_ACCESS_KEY)"
  export AWS_ACCESS_KEY_ID AWS_SECRET_ACCESS_KEY
}

open_repository() {
  local said code=0
  said="$(restic cat config 2>&1 >/dev/null)" || code=$?
  if [ "$code" = 1 ] && grep -qxE 'Fatal: unable to open config file: Stat: The specified bucket does not exist\.?' <<<"$said"; then code=10; fi
  case "$code" in
    0) return 0 ;;
    10)
      said="$(restic init 2>&1 >/dev/null)" || die "restic could not make the backup repository at ${BACKUP_REPOSITORY}: ${said}"
      ok "made the backup repository at ${BACKUP_REPOSITORY}, where restic found none"
      ;;
    *) die "restic could not open the backup repository at ${BACKUP_REPOSITORY} (exit ${code}): ${said}; nothing is made in its place" ;;
  esac
}

container() { docker ps -a --filter "label=com.docker.compose.service=$1" --format '{{.Names}}' | head -1; }

stores_here() {
  MONGO="$(container mongodb)"; [ -n "$MONGO" ] || die "Mongo's container is not here"
  POSTGRES="$(container postgresql)"; [ -n "$POSTGRES" ] || die "Temporal's Postgres container is not here"
  docker inspect "$HEADSCALE" >/dev/null 2>&1 || die "Headscale's container is not here"
  docker inspect "$CADDY" >/dev/null 2>&1 || die "Caddy's container is not here"
  MONGO_ROOT_PASSWORD="$(grep '^MONGO_ROOT_PASSWORD=' "$COMPOSE_ENV" | cut -d= -f2-)"
  [ -n "$MONGO_ROOT_PASSWORD" ] || die "${COMPOSE_ENV} has no MONGO_ROOT_PASSWORD"
}

dump_stores() {
  local db
  printf 'password: %s\n' "$MONGO_ROOT_PASSWORD" | docker exec -i "$MONGO" sh -c 'cat > /tmp/koala-backup.yaml && chmod 600 /tmp/koala-backup.yaml'
  docker exec "$MONGO" sh -c 'mongodump --quiet --config /tmp/koala-backup.yaml --username admin --authenticationDatabase admin --archive --gzip; code=$?; rm -f /tmp/koala-backup.yaml; exit $code' > "$STAGE/mongo.archive.gz"
  ok "Mongo dumped ($(du -h "$STAGE/mongo.archive.gz" | cut -f1))"

  for db in temporal temporal_visibility; do
    docker exec "$POSTGRES" pg_dump -U temporal -Fc "$db" > "$STAGE/$db.pgdump"
  done
  ok "Temporal's databases dumped"

  copy_headscale "$STAGE"

  docker cp "$CADDY:/data" - > "$STAGE/caddy-data.tar"
  ok "Caddy's certificates and keys copied"

  if docker inspect "$MAIL" >/dev/null 2>&1; then
    docker cp "$MAIL:/var/lib/dkim" - > "$STAGE/dkim.tar"
    ok "the mail server's DKIM key copied, so the published DKIM record stays true"
  fi
}

backed_up_paths() {
  PATHS=("$STAGE" "$REPO_DIR/.env" "$ENV_FILE" "$REPO_DIR/apps/backend/data")
  [ -d /var/lib/tailscale ] && PATHS+=(/var/lib/tailscale)
  return 0
}

send_snapshot() {
  local snapshot
  backed_up_paths
  restic backup --quiet --host "$TAG" --tag "$TAG" --exclude "$REPO_DIR/apps/backend/data/logs" "${PATHS[@]}"
  snapshot="$(restic snapshots --tag "$TAG" --latest 1 --json | node -e 'let s="";process.stdin.on("data",(d)=>s+=d).on("end",()=>{const x=JSON.parse(s).at(-1);console.log(`${x.short_id} at ${x.time}`)})')"
  record_success "$METRICS_DIR" "$(date +%s)"
  ok "backed up to ${BACKUP_REPOSITORY}: snapshot ${snapshot}"
}

main() {
  set -euo pipefail
  local said
  [ "$(id -u)" -eq 0 ] || die "Run as root: this reads every store root keeps."
  [ -x "$RESTIC" ] || die "restic is not at $RESTIC; bootstrap.sh and update.sh install the pinned release there through harden-host.sh"

  . "$(dirname "${BASH_SOURCE[0]}")/backup-settings.sh"
  said="$(backup_settings_apart "$ENV_FILE" 2>&1)" || die "$said"
  repository_settings

  if [ "${1:-backup}" = check ]; then
    restic check
    ok "the backup repository is whole"
    exit 0
  fi

  open_repository
  stores_here

  rm -rf "$STAGE"
  install -d -m 700 "$STAGE"
  HEADSCALE_STOPPED=0
  trap restart_headscale EXIT

  dump_stores
  send_snapshot

  restic forget --quiet --tag "$TAG" --keep-daily 14 --keep-weekly 8 --keep-monthly 12 --prune
  rm -rf "$STAGE"
  ok "kept 14 daily, 8 weekly and 12 monthly backups"
}

if [[ "${BASH_SOURCE[0]}" == "$0" ]]; then main "$@"; fi
