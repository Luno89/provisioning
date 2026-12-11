#!/usr/bin/env bash
set -euo pipefail

REPO_DIR="${REPO_DIR:-/opt/nowrinkles}"
ENV_FILE="$REPO_DIR/apps/backend/.env"
COMPOSE_ENV="$REPO_DIR/.env"
DATA_DIR="$REPO_DIR/apps/backend/data"
STAGE=/var/lib/koala-backup/stage
RESTORED=/var/lib/koala-backup/restored
TAG=koala-root
HEADSCALE=provisioning-headscale
CADDY=nowrinkles-caddy
MAIL=nowrinkles-mail
K3S_UNIT=/etc/systemd/system/k3s-provisioning-lunorica.service

GREEN='\033[0;32m'; YELLOW='\033[1;33m'; RED='\033[0;31m'; NC='\033[0m'
ok()   { echo -e "  ${GREEN}✅${NC} $1"; }
warn() { echo -e "  ${YELLOW}⚠${NC}  $1"; }
die()  { echo -e "  ${RED}❌${NC} $1" >&2; exit 1; }

USAGE="usage: restore.sh <snapshot id | latest> [--kit <recovery kit file>]  (list snapshots with: restic snapshots)"
SNAPSHOT="${1:-}"
[ -n "$SNAPSHOT" ] || die "$USAGE"
KIT=""
if [ $# -gt 1 ]; then
  [ "${2:-}" = --kit ] && [ -n "${3:-}" ] && [ $# -eq 3 ] || die "$USAGE"
  KIT="$3"
  [ -f "$KIT" ] || die "there is no recovery kit at ${KIT}"
fi
[ "$(id -u)" -eq 0 ] || die "Run as root: this replaces every store root keeps."
RESTIC=/usr/local/bin/restic
restic() { "$RESTIC" "$@"; }
[ -x "$RESTIC" ] || die "restic is not at $RESTIC; bootstrap.sh installs the pinned release there through harden-host.sh"
[ -f "$ENV_FILE" ] && [ -f "$COMPOSE_ENV" ] || die "bootstrap.sh has not run here; a restore goes onto a freshly bootstrapped root"

setting() { grep "^$1=" "$2" 2>/dev/null | tail -1 | cut -d= -f2- || true; }
put() { local key="$1" value="$2" file="$3"; if grep -q "^${key}=" "$file"; then sed -i "s|^${key}=.*|${key}=${value}|" "$file"; else echo "${key}=${value}" >> "$file"; fi; }
. "$(dirname "${BASH_SOURCE[0]}")/backup-settings.sh"
. "$(dirname "${BASH_SOURCE[0]}")/recovery-kit.sh"
if [ -n "$KIT" ]; then
  said="$(kit_backup_env "$KIT" "$BACKUP_ENV" 2>&1)" || die "$said"
  ok "the recovery kit's backup settings written to ${BACKUP_ENV}, root's alone"
fi

RESTIC_REPOSITORY="$(backup_setting BACKUP_REPOSITORY)"
[ -n "$RESTIC_REPOSITORY" ] || die "set BACKUP_REPOSITORY, BACKUP_PASSWORD, AWS_ACCESS_KEY_ID and AWS_SECRET_ACCESS_KEY (here or in ${BACKUP_ENV}) to the repository to restore from"
RESTIC_PASSWORD="$(backup_setting BACKUP_PASSWORD)"
[ -n "$RESTIC_PASSWORD" ] || die "BACKUP_PASSWORD is not set; without it the backup cannot be read"
AWS_ACCESS_KEY_ID="$(backup_setting AWS_ACCESS_KEY_ID)"; AWS_SECRET_ACCESS_KEY="$(backup_setting AWS_SECRET_ACCESS_KEY)"
export RESTIC_REPOSITORY RESTIC_PASSWORD AWS_ACCESS_KEY_ID AWS_SECRET_ACCESS_KEY

container() { docker ps -a --filter "label=com.docker.compose.service=$1" --format '{{.Names}}' | head -1; }
MONGO="$(container mongodb)"; [ -n "$MONGO" ] || die "Mongo's container is not here"
POSTGRES="$(container postgresql)"; [ -n "$POSTGRES" ] || die "Temporal's Postgres container is not here"
TEMPORAL="$(container temporal)"; [ -n "$TEMPORAL" ] || die "Temporal's container is not here"

rm -rf "$RESTORED"
install -d -m 700 "$RESTORED"
if [ "$SNAPSHOT" = latest ]; then restic restore latest --tag "$TAG" --target "$RESTORED" >/dev/null
else restic restore "$SNAPSHOT" --target "$RESTORED" >/dev/null; fi
FROM="$RESTORED$STAGE"
for piece in mongo.archive.gz temporal.pgdump temporal_visibility.pgdump headscale.tar caddy-data.tar; do
  [ -s "$FROM/$piece" ] || die "the backup has no ${piece}; nothing was changed"
done
[ -f "$RESTORED$ENV_FILE" ] && [ -f "$RESTORED$COMPOSE_ENV" ] || die "the backup has no env files; nothing was changed"
ok "snapshot ${SNAPSHOT} read from ${RESTIC_REPOSITORY}"
if [ -n "$KIT" ]; then
  KIT_DOMAIN="$(kit_domain "$KIT")" || die "the recovery kit cannot be read; nothing was changed"
  [ "$KIT_DOMAIN" = "$(setting DOMAIN "$RESTORED$COMPOSE_ENV")" ] || die "the recovery kit is for ${KIT_DOMAIN}, not the root this snapshot holds; nothing was changed"
  DIFFER="$(kit_differs "$KIT" "$RESTORED$ENV_FILE")" || die "the snapshot does not hold ${DIFFER} as the recovery kit has them, so the kit is not this root's or a key changed after it was made; nothing was changed"
  ok "the snapshot holds the keys the recovery kit has"
fi

FRESH_MONGO_PASSWORD="$(setting MONGO_ROOT_PASSWORD "$COMPOSE_ENV")"
FRESH_MONGO_URI="$(setting MONGO_URI "$ENV_FILE")"
FRESH_OTEL="$(setting OTEL_CLUSTER_COLLECTOR "$COMPOSE_ENV")"
FRESH_MESH_IP="$(tailscale ip -4 2>/dev/null | head -n1 || true)"

systemctl stop nowrinkles.service nowrinkles-workers.service 2>/dev/null || true
ok "Koala stopped"

cp "$RESTORED$COMPOSE_ENV" "$COMPOSE_ENV"
cp "$RESTORED$ENV_FILE" "$ENV_FILE"
put MONGO_ROOT_PASSWORD "$FRESH_MONGO_PASSWORD" "$COMPOSE_ENV"
put MONGO_URI "$FRESH_MONGO_URI" "$ENV_FILE"
[ -n "$FRESH_OTEL" ] && put OTEL_CLUSTER_COLLECTOR "$FRESH_OTEL" "$COMPOSE_ENV"
strip_backup_settings "$ENV_FILE"
find "$DATA_DIR" -mindepth 1 -maxdepth 1 ! -name logs -exec rm -rf {} +
cp -a "$RESTORED$DATA_DIR/." "$DATA_DIR/"
source "$REPO_DIR/scripts/root-node/remount.sh"
remount_data_users "$DATA_DIR"
REPO_DIR="$REPO_DIR" bash "$REPO_DIR/scripts/root-node/units.sh" >/dev/null
(cd "$REPO_DIR" && npx tsx apps/backend/src/scripts/root-services.ts --compose "docker compose" temporal-keys) \
  || die "Temporal's certificate and key could not be made from the restored env; the step that failed says why above"
ok "env and data restored, keeping this host's own Mongo password and collector address"
(cd "$REPO_DIR" && COMPOSE_ENV="$COMPOSE_ENV" npx tsx scripts/root-node/dns.ts setup >/dev/null && npx tsx apps/backend/src/scripts/root-services.ts --compose "docker compose" caddy) \
  || die "Caddy's certificate and DNS settings could not be made from the restored env; run: COMPOSE_ENV=$COMPOSE_ENV npx tsx scripts/root-node/dns.ts setup"

docker stop "$CADDY" >/dev/null
docker cp - "$CADDY:/" < "$FROM/caddy-data.tar"
docker start "$CADDY" >/dev/null
if [ "$(setting CERTIFICATES "$COMPOSE_ENV")" = internal ]; then
  CADDY_AUTHORITY="$(mktemp)"
  docker cp "$CADDY:/data/caddy/pki/authorities/local/root.crt" "$CADDY_AUTHORITY"
  if ! bash "$REPO_DIR/scripts/root-node/lab-trust.sh" "$CADDY_AUTHORITY"; then
    rm -f "$CADDY_AUTHORITY"
    die "this lab host could not trust the restored authority; the step says why above"
  fi
  rm -f "$CADDY_AUTHORITY"
  REPO_DIR="$REPO_DIR" bash "$REPO_DIR/scripts/root-node/units.sh" >/dev/null
  ok "Caddy's certificates restored, and this lab host trusts the restored authority"
else
  ok "Caddy's certificates restored"
fi

if [ -s "$FROM/dkim.tar" ] && docker inspect "$MAIL" >/dev/null 2>&1; then
  docker stop "$MAIL" >/dev/null
  docker cp - "$MAIL:/var/lib" < "$FROM/dkim.tar"
  docker start "$MAIL" >/dev/null
  ok "the mail server signs with the DKIM key its DNS record publishes"
fi

docker stop "$HEADSCALE" >/dev/null
docker cp - "$HEADSCALE:/var/lib" < "$FROM/headscale.tar"
docker start "$HEADSCALE" >/dev/null
ok "Headscale's database and noise key restored"

printf 'password: %s\n' "$FRESH_MONGO_PASSWORD" | docker exec -i "$MONGO" sh -c 'cat > /tmp/koala-restore.yaml && chmod 600 /tmp/koala-restore.yaml'
docker exec -i "$MONGO" sh -c 'mongorestore --quiet --config /tmp/koala-restore.yaml --username admin --authenticationDatabase admin --drop --archive --gzip --nsExclude "admin.*" --nsExclude "config.*" --nsExclude "local.*"; code=$?; rm -f /tmp/koala-restore.yaml; exit $code' < "$FROM/mongo.archive.gz"
ok "Mongo restored"

docker stop "$TEMPORAL" >/dev/null
for db in temporal temporal_visibility; do
  docker exec -i "$POSTGRES" pg_restore -U temporal --clean --if-exists --no-owner -d "$db" < "$FROM/$db.pgdump"
done
docker start "$TEMPORAL" >/dev/null
ok "Temporal's databases restored"

if [ -d "$RESTORED/var/lib/tailscale" ]; then
  systemctl stop tailscaled
  rm -rf /var/lib/tailscale
  cp -a "$RESTORED/var/lib/tailscale" /var/lib/tailscale
  command -v restorecon >/dev/null 2>&1 && restorecon -R /var/lib/tailscale
  systemctl start tailscaled
  MESH_IP=""
  for _ in $(seq 1 60); do MESH_IP="$(tailscale ip -4 2>/dev/null | head -n1 || true)"; [ -n "$MESH_IP" ] && tailscale status >/dev/null 2>&1 && break; sleep 2; done
  [ -n "$MESH_IP" ] || die "this host did not come back on the mesh as the old root; check Headscale and tailscaled"
  ok "this host is the old root on the mesh again, at ${MESH_IP}"
  if [ -n "$FRESH_MESH_IP" ] && [ "$FRESH_MESH_IP" != "$MESH_IP" ] && [ -f "$K3S_UNIT" ] && grep -q "${FRESH_MESH_IP}/32" "$K3S_UNIT"; then
    sed -i "s|${FRESH_MESH_IP}/32|${MESH_IP}/32|g" "$K3S_UNIT"
    systemctl daemon-reload
    systemctl restart "$(basename "$K3S_UNIT")"
    ok "k3s serves its node ports on ${MESH_IP} again"
  fi
  (cd "$REPO_DIR" && npx tsx apps/backend/src/scripts/root-services.ts --compose "docker compose" registry) \
    || die "the image registry did not start; the step that failed says why above"
else
  warn "the backup holds no mesh identity for this host; run bootstrap.sh again to join the mesh as a new node"
fi

REPO_DIR="$REPO_DIR" COMPOSE_ENV="$COMPOSE_ENV" BACKEND_ENV="$ENV_FILE" bash "$REPO_DIR/scripts/root-node/root-telemetry.sh" \
  || die "the restored root cannot be measured; see above, then run: bash ${REPO_DIR}/scripts/root-node/root-telemetry.sh && systemctl start nowrinkles"
ok "root's services are measured again, the exporters reading with the passwords the restored env holds"

systemctl start nowrinkles.service nowrinkles-workers.service
rm -rf "$RESTORED"
ok "Koala started on what snapshot ${SNAPSHOT} held"
echo
echo "Next: publish the instance image again, which the restored registry does not hold:"
echo "  bash ${REPO_DIR}/scripts/root-node/update.sh   (a lab)   or   bash ${REPO_DIR}/scripts/root-node/release-watch.sh"
