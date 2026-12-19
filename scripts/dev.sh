#!/usr/bin/env bash
set -euo pipefail

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
DEV_DATA="${ROOT}/apps/backend/data/dev"
KUBECONFIG_FILE=/etc/rancher/k3s/k3s.yaml
IMAGE=127.0.0.1:5000/nowrinkles/app:dev

if [ "$(id -u)" -eq 0 ]; then
  echo "Run npm run dev as yourself, not with sudo; it asks for sudo itself only where it must."
  exit 1
fi

. "${ROOT}/scripts/lib/docker.sh"
docker_as_person "${ROOT}/scripts/dev.sh" "$@"

STEP=0
say() { STEP=$((STEP + 1)); printf '\n\033[1m[%s] %s\033[0m\n' "${STEP}" "$1"; }
. "${ROOT}/scripts/quietly.sh"
. "${ROOT}/scripts/dev-logs.sh"
DEV_LOGS="$(dev_logs "${ROOT}")"

JOINING=0
npx tsx "${ROOT}/apps/backend/src/scripts/dev-machine.ts" joined || JOINING=1

say "Terraform's providers, pinned, in the mirror every stack installs from"
quietly sh "${ROOT}/scripts/terraform-providers.sh" "${ROOT}/bin/terraform-providers"
echo "  ready"

say "Root's services: Temporal, Mongo, Headscale, the registry, and Mailpit, the mailbox root's mail goes to"
. "${ROOT}/scripts/dev-compose.sh"
dev_compose_env "${ROOT}"
npx tsx "${ROOT}/apps/backend/src/scripts/root-services.ts" --compose "${ROOT}/bin/docker-compose" temporal mongo headscale registry mailpit

if [ -x /usr/local/bin/k3s-provisioning-lunorica-uninstall.sh ]; then
  say "Removing the k3s dev ran before (provisioning-lunorica); this computer gets a machine's k3s instead"
  sudo /usr/local/bin/k3s-provisioning-lunorica-uninstall.sh
fi

if systemctl is-active --quiet firewalld && ! firewall-cmd --zone=trusted --list-sources 2>/dev/null | grep -qw 10.42.0.0/16; then
  say "Letting the pods on this computer reach root on it (firewalld: 10.42.0.0/16 trusted)"
  sudo firewall-cmd --permanent --zone=trusted --add-source=10.42.0.0/16 >/dev/null
  sudo firewall-cmd --reload >/dev/null
fi

mkdir -p "${DEV_DATA}"
IMAGE_INPUTS="$(cat "${ROOT}/Dockerfile" "${ROOT}/package-lock.json" "${ROOT}/docker/entrypoint.sh" | sha256sum | cut -d' ' -f1)"
if [ "$(cat "${DEV_DATA}/image.sha" 2>/dev/null || true)" != "${IMAGE_INPUTS}" ] || ! curl -fsS -o /dev/null "http://127.0.0.1:5000/v2/nowrinkles/app/manifests/dev" -H 'Accept: application/vnd.oci.image.index.v1+json, application/vnd.oci.image.manifest.v1+json, application/vnd.docker.distribution.manifest.list.v2+json, application/vnd.docker.distribution.manifest.v2+json'; then
  say "Building the image Koala's pods start from (its tools; they run this checkout)"
  quietly docker build -t "${IMAGE}" "${ROOT}"
  quietly docker push "${IMAGE}"
  echo "  built and pushed to root's registry"
  printf '%s\n' "${IMAGE_INPUTS}" > "${DEV_DATA}/image.sha"
fi

say "Root"
npx tsx "${ROOT}/apps/backend/src/scripts/dev-root.ts"
echo "  settings in ${DEV_DATA}"
set -a; . "${DEV_DATA}/urls.env"; set +a
with_env() { echo "set -a; . '${DEV_DATA}/$1.env'; set +a; exec $2"; }

bash "${ROOT}/scripts/stop-dev-servers.sh" 3002 5173 5175

KOALA_COVERAGE=""
if [ "${COUPLING_LIVE:-}" = 1 ]; then
  export COUPLING_LIVE_DIR="${ROOT}/tests/.coupling/live"
  KOALA_COVERAGE="${COUPLING_LIVE_DIR}"
  mkdir -p "${COUPLING_LIVE_DIR}"
  rm -rf "${COUPLING_LIVE_DIR}/raw" "${COUPLING_LIVE_DIR}/pids" "${COUPLING_LIVE_DIR}/request"
  mkdir -p "${COUPLING_LIVE_DIR}/raw"
  export NODE_V8_COVERAGE="${COUPLING_LIVE_DIR}/raw"
  export NODE_OPTIONS="--enable-source-maps --import ${ROOT}/tests/coupling/live-hook.mjs ${NODE_OPTIONS:-}"
fi

ROOT_NAMES="root,root-worker,web-root,web-koala"
ROOT_PROCESSES=(
  "bash -c \"$(with_env root 'npm run -s dev -w apps/backend')\""
  "bash -c \"$(with_env root 'npm run -s dev:worker -w apps/backend')\""
  "KOALA_BACKEND=http://localhost:3002 VITE_API_BASE=/api npm run -s dev -w apps/frontend -- --logLevel warn --port 5175 --strictPort --host 0.0.0.0"
  "KOALA_BACKEND=http://127.0.0.1:30320 VITE_API_BASE=/api npm run -s dev -w apps/frontend -- --logLevel warn --port 5173 --strictPort"
)

if [ "${JOINING}" = 1 ]; then
  say "This computer joins your account as a machine, and Koala is put on it; the join asks sudo once only if something it installs is missing"
  npx concurrently --names "${ROOT_NAMES}" "${ROOT_PROCESSES[@]}" > "${DEV_LOGS}/first-start.log" 2>&1 &
  STARTING=$!
  trap 'kill ${STARTING} 2>/dev/null || true' EXIT
  npx tsx "${ROOT}/tests/lib/image-cache.ts" ensure
  npx tsx "${ROOT}/apps/backend/src/scripts/dev-machine.ts"
  kill "${STARTING}" 2>/dev/null || true
  wait "${STARTING}" 2>/dev/null || true
  trap - EXIT
fi

say "Your Koala runs this checkout's instance chart, with the values it was installed with"
npx tsx "${ROOT}/apps/backend/src/scripts/install-koala.ts" --kubeconfig "${KUBECONFIG_FILE}" --release instance --namespace nowrinkles --chart "${ROOT}/charts/instance" -- --reset-then-reuse-values --set-string "dev.coverage=${KOALA_COVERAGE}"
if [ -n "${KOALA_COVERAGE}" ]; then
  say "Starting your Koala's pods again, so what they run is measured from their start"
  KOALA_DEPLOYMENTS="deployment/instance-backend deployment/instance-worker-engine deployment/instance-worker-cluster deployment/instance-worker-host"
  quietly k3s kubectl --kubeconfig "${KUBECONFIG_FILE}" -n nowrinkles rollout restart ${KOALA_DEPLOYMENTS}
  for deployment in ${KOALA_DEPLOYMENTS}; do
    quietly k3s kubectl --kubeconfig "${KUBECONFIG_FILE}" -n nowrinkles rollout status "${deployment}" --timeout=0
  done
  echo "  started"
fi

COLLECTOR_IP="$(k3s kubectl --kubeconfig "${KUBECONFIG_FILE}" -n monitoring get service otel-collector -o 'jsonpath={.spec.clusterIP}' 2>/dev/null || true)"
if [ -n "${COLLECTOR_IP}" ] && [ "${COLLECTOR_IP}" != None ]; then
  export OTEL_EXPORTER_OTLP_ENDPOINT="http://${COLLECTOR_IP}:4318"
  TELEMETRY_LINE="root's telemetry goes to the collector on this computer's k3s, beside your Koala's (Grafana: koala_role root)"
else
  TELEMETRY_LINE="your Koala has not installed its collector yet; root's telemetry goes to it from the next start"
fi
KOALA_REVISION="$(k3s kubectl --kubeconfig "${KUBECONFIG_FILE}" -n nowrinkles get configmap instance-env -o 'jsonpath={.data.KOALA_RELEASE_REVISION}')"

say "Dev runs as production does; the logs of root and your Koala's pods follow"
echo "  ${TELEMETRY_LINE}"
echo "  Root:        ${ROOT_WEB}   (sign in here)"
echo "  Your Koala:  ${INSTANCE_WEB}   (pods on this computer's k3s, running this checkout under a watcher)"

exec npx concurrently --kill-others-on-fail \
  --names "${ROOT_NAMES},machine,koala" \
  --prefix-colors "red,yellow,white,gray,gray,cyan,green,blue" \
  "${ROOT_PROCESSES[@]}" \
  "npx tsx ${ROOT}/apps/backend/src/scripts/dev-machine.ts --revision ${KOALA_REVISION}" \
  "until k3s kubectl --kubeconfig ${KUBECONFIG_FILE} -n nowrinkles logs -f --prefix --all-containers --max-log-requests 20 -l 'app.kubernetes.io/part-of=nowrinkles-instance,app.kubernetes.io/component in (backend,worker-host,worker-cluster,worker-engine)'; do sleep 5; done"
