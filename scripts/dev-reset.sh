#!/usr/bin/env bash
set -euo pipefail

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
COMPOSE="${ROOT}/bin/docker-compose"
DATA_HOME="${XDG_DATA_HOME:-$HOME/.local/share}/koala"
CONFIG_HOME="${XDG_CONFIG_HOME:-$HOME/.config}/koala"

if [ "$(id -u)" -eq 0 ]; then
  echo "Run npm run dev:reset as yourself, not with sudo."
  exit 1
fi

. "${ROOT}/scripts/lib/docker.sh"
docker_as_person "${ROOT}/scripts/dev-reset.sh" "$@"

say() { printf '\n\033[1m%s\033[0m\n' "$1"; }

say "What this reset keeps, and what the next npm run dev downloads"
(cd "${ROOT}" && npx tsx tests/lib/dev-reset-keeps.ts "$@")

say "Stopping dev's root and web servers"
bash "${ROOT}/scripts/stop-dev-servers.sh" 3002 5173 5175

if [ "${1:-}" = "--all" ]; then
  say "Removing this computer as a machine: its k3s with the Koala on it, its token, its service"
  (cd "${ROOT}" && npx tsx apps/local-agent/src/index.ts remove)
else
  say "Starting this computer over as a machine: its cluster emptied with k3s kept installed, off the private network with Tailscale keeping you as its operator, its token and service gone (npm run dev:reset -- --all removes k3s too)"
  (cd "${ROOT}" && npx tsx apps/local-agent/src/index.ts start-over)
fi
rm -rf "${DATA_HOME}/machine" "${DATA_HOME}/cluster-wanted" "${DATA_HOME}/koala-here" "${CONFIG_HOME}/koala-values.yaml"

say "Dropping root's dev database (koala_dev_root)"
. "${ROOT}/scripts/dev-compose.sh"
MONGO_PASSWORD="$(dev_mongo_password "${ROOT}")"
"${COMPOSE}" -f "${ROOT}/docker-compose.mongo.yml" exec -T mongodb \
  mongosh --quiet -u admin -p "${MONGO_PASSWORD}" --authenticationDatabase admin \
  --eval 'db.getSiblingDB("koala_dev_root").dropDatabase()'

say "Emptying root's Temporal, Headscale and Mailpit"
dev_compose_empty "${ROOT}"

say "Forgetting what dev wrote for root, and dev's logs"
rm -rf "${ROOT}/apps/backend/data/dev"
. "${ROOT}/scripts/dev-logs.sh"
dev_logs_clear "${ROOT}"

echo ""
echo "Dev is reset. npm run dev starts it fresh: root, a new owner, this computer joined as their machine, Koala on it."
