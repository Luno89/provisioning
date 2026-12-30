#!/usr/bin/env bash

REPO_DIR="${REPO_DIR:-/opt/nowrinkles}"
SERVICE="${SERVICE:-nowrinkles}"
REGISTRY="${REGISTRY:-127.0.0.1:5000}"
IMAGE_REPO="nowrinkles/app"
PUBLISHED_IMAGE="${PUBLISHED_IMAGE-ghcr.io/luno89/nowrinkles/app}"
SIGNERS="${RELEASE_SIGNERS:-/etc/koala/release-signers}"
HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
LAB_SH="${HERE}/lab.sh"
ROOT_TLS_SH="${HERE}/root-tls.sh"
ROOT_READY_SH="${HERE}/root-ready.sh"
LISTENING_SH="${HERE}/listening.sh"
HEADSCALE_KEY_SH="${HERE}/headscale-key.sh"
BACKEND_ENV="apps/backend/.env"
WATCH_UNITS=/etc/systemd/system
UPDATING=/run/koala-watch/updating
FORCE=0
TARGET_REF=""
REACHED=()

GREEN='\033[0;32m'; YELLOW='\033[1;33m'; RED='\033[0;31m'; NC='\033[0m'
ok()   { echo -e "  ${GREEN}✅${NC} $1"; }
warn() { echo -e "  ${YELLOW}⚠${NC}  $1"; }
die()  { echo -e "  ${RED}❌${NC} $1"; exit 1; }
step() { echo -e "\n${GREEN}▶${NC} $1"; }

declare -gA PIECE_NAMES=([harden]="the host's settings" [image]="the instance image instances move to" [seed]="the catalogues in Mongo" [units]="the systemd units" [caddy]="Caddy's DNS settings and Caddyfile" [temporal]="Temporal's settings" [mongo]="Mongo's settings" [k3s]="root's k3s" [telemetry]="the registry and root's measuring" [mail]="the mail server")

update_arguments() {
  local arg
  for arg in "$@"; do
    case "$arg" in
      --force) FORCE=1 ;;
      -*) echo "Unknown flag: $arg" >&2; exit 2 ;;
      *) TARGET_REF="$arg" ;;
    esac
  done
}

env_value() { grep -E "^$1=" .env 2>/dev/null | tail -n1 | cut -d= -f2- || true; }

root_libraries() {
  [ -f "$LAB_SH" ] || LAB_SH="scripts/root-node/lab.sh"
  [ -f "$ROOT_TLS_SH" ] || ROOT_TLS_SH="scripts/root-node/root-tls.sh"
  [ -f "$ROOT_READY_SH" ] || ROOT_READY_SH="scripts/root-node/root-ready.sh"
  [ -f "$ROOT_READY_SH" ] || die "root-ready.sh is neither beside this update.sh nor in ${REPO_DIR}: it waits for root to say it is ready after a restart"
  [ -f "$(dirname "$ROOT_READY_SH")/ready-verdict.ts" ] || die "ready-verdict.ts is not beside ${ROOT_READY_SH}: it judges what root says while the wait runs"
  source "$ROOT_READY_SH"
  [ -f "$LISTENING_SH" ] || die "listening.sh is not beside this update.sh: it checks root answers on loopback and the mesh alone before restarting"
  source "$LISTENING_SH"
  [ -f "$HEADSCALE_KEY_SH" ] || die "headscale-key.sh is not beside this update.sh: it renews root's Headscale API key"
  source "$HEADSCALE_KEY_SH"
  [ -f "$ROOT_TLS_SH" ] || die "root-tls.sh is neither beside this update.sh nor in ${REPO_DIR}: it turns an older root's ROOT_TLS into CERTIFICATES before anything reads them"
}

root_kind() {
  local renamed
  renamed="$(bash "$ROOT_TLS_SH" .env 2>&1)" || die "$renamed"
  [ -n "$renamed" ] && ok "$renamed"
  LAB="$(bash "$LAB_SH" "$(env_value CERTIFICATES)" "$(env_value DOMAIN)" 2>&1)" || die "$LAB"
}

set_backend_env() {
  if grep -q "^$1=" "$BACKEND_ENV"; then
    sed -i "s|^$1=.*|$1=$2|" "$BACKEND_ENV"
  else
    echo "$1=$2" >> "$BACKEND_ENV"
  fi
}

install_units() {
  REPO_DIR="$REPO_DIR" bash scripts/root-node/units.sh
}

published() {
  curl -fsS "http://${REGISTRY}/v2/${IMAGE_REPO}/tags/list" 2>/dev/null | grep -q "\"$1\""
}

watch_update_begins() {
  [ -f "${WATCH_UNITS}/koala-watch-record.service" ] || return 0
  systemctl start koala-watch-check.service || warn "root's watch could not look at root before this update: journalctl -u koala-watch-check.service says why"
  install -d -m 755 "$(dirname "$UPDATING")"
  echo "$$" > "$UPDATING"
}

watch_update_ended() {
  [ -f "${WATCH_UNITS}/koala-watch-record.service" ] && [ -f "$UPDATING" ] || return 0
  if systemctl start koala-watch-record.service; then
    ok "root's watch has recorded root as this update leaves it, and tells what changes from here"
  else
    warn "root's watch did not record root as this update leaves it, so it will tell what the update changed: journalctl -u koala-watch-record.service says why"
  fi
  rm -f "$UPDATING"
}

update_ends() {
  rm -f "$BINDINGS" "$VERIFY"
  watch_update_ended
}

release_helpers() {
  local here
  here="$(dirname "$(readlink -f "${BASH_SOURCE[0]}")")"
  BINDINGS="$(mktemp)"
  VERIFY="$(mktemp)"
  trap update_ends EXIT
  cp "${here}/cdktf-bindings.sh" "$BINDINGS" || die "cdktf-bindings.sh must sit beside update.sh"
  cp "${here}/verify-release.sh" "$VERIFY" || die "verify-release.sh must sit beside update.sh"
}

ensure_platform_keys() {
  local KEY_NAME
  for KEY_NAME in SESSION_KEY DATA_KEY PAYLOAD_KEY EGRESS_KEY TEMPORAL_KEY; do
    grep -qE "^${KEY_NAME}=.{32,}$" "$BACKEND_ENV" && continue
    sed -i "/^${KEY_NAME}=/d" "$BACKEND_ENV"
    echo "${KEY_NAME}=$(openssl rand -hex 32)" >> "$BACKEND_ENV"
    ok "${KEY_NAME} generated"
  done
}

root_services() {
  npx tsx apps/backend/src/scripts/root-services.ts --compose "docker compose" "$@"
}

update_temporal() {
  root_services temporal
}

install_dependencies() {
  npm ci --ignore-scripts --silent && node scripts/fix-dnd-kit-hoisting.js
}

registry_digest() {
  curl -fsSI \
    -H 'Accept: application/vnd.oci.image.index.v1+json, application/vnd.oci.image.manifest.v1+json, application/vnd.docker.distribution.manifest.list.v2+json, application/vnd.docker.distribution.manifest.v2+json' \
    "http://${REGISTRY}/v2/${IMAGE_REPO}/manifests/$1" | tr -d '\r' | sed -n 's/^[Dd]ocker-[Cc]ontent-[Dd]igest: *//p'
}

ensure_cdktf_bindings() {
  bash "$BINDINGS" "$REPO_DIR"
}

temporal_cli() { docker run --rm --network "container:${TEMPORAL}" --entrypoint temporal "${TEMPORAL_CLI}" "$@"; }

STANDING_WORKFLOWS_TS="apps/backend/src/scripts/standing-workflows.ts"

standing_workflows() {
  local said complaint
  if [ ! -f "${REPO_DIR}/${STANDING_WORKFLOWS_TS}" ]; then
    warn "The release root runs names no standing workflows (it has no ${STANDING_WORKFLOWS_TS}), so every busy workflow holds the update back"
    return 0
  fi
  complaint="$(mktemp)"
  if ! said="$(cd "$REPO_DIR" && npx tsx "$STANDING_WORKFLOWS_TS" 2>"$complaint")"; then
    said="$(cat "$complaint")"
    rm -f "$complaint"
    die "Could not read which workflows the release root runs keeps standing: ${said}. Nothing was changed."
  fi
  rm -f "$complaint"
  STANDING=" $(printf '%s' "$said" | tr '\n' ' ') "
}

work_in_flight() {
  local temporal_compose address listed="" temporal_at="" working="" waiting=0 id described running STANDING=" "
  step "Checking for work in flight"
  TEMPORAL="$(docker ps --filter label=com.docker.compose.service=temporal --format '{{.Names}}' | head -1)"
  if [ -z "$TEMPORAL" ]; then
    warn "No Temporal container is running, so nothing can be in flight"
    return 0
  fi
  standing_workflows
  temporal_compose="${REPO_DIR}/docker-compose.temporal.yml"
  [ -f "$temporal_compose" ] || die "Temporal runs, but ${temporal_compose}, which names the admin tools image whose temporal CLI lists the workflows in flight, is not there. Nothing was changed."
  TEMPORAL_CLI="$(awk '/image:[[:space:]]*temporalio\/admin-tools:/ { print $2; exit }' "$temporal_compose")"
  [ -n "$TEMPORAL_CLI" ] || die "${temporal_compose} names no temporalio/admin-tools image, whose temporal CLI lists the workflows in flight. Nothing was changed."
  for address in 127.0.0.1:7236 temporal:7233; do
    if listed="$(temporal_cli workflow list --address "$address" --query 'ExecutionStatus="Running"' 2>&1)"; then
      temporal_at="$address"
      break
    fi
  done
  [ -n "$temporal_at" ] || die "Could not list the workflows in flight: ${listed}"
  for id in $(printf '%s\n' "$listed" | awk '$1 == "Running" { print $2 }'); do
    described="$(temporal_cli workflow describe --address "$temporal_at" --workflow-id "$id" -o json 2>&1)" || die "Could not describe ${id}: ${described}"
    if ! printf '%s\n' "$described" | grep -E '"pending(Activities|WorkflowTask)"' >/dev/null; then
      waiting=$((waiting + 1))
    elif [[ "$STANDING" == *" ${id} "* ]]; then
      ok "${id} stands and is busy now; root starts it again as it comes back, so it holds no update back"
    else
      working="${working}${working:+ }${id}"
    fi
  done
  running="$(printf '%s' "$working" | wc -w)"
  [ "$waiting" -eq 0 ] || ok "${waiting} workflow(s) wait on a timer or a person, which a restart costs nothing"
  if [ "$running" -gt 0 ]; then
    warn "Working now: ${working}"
    if [ "$FORCE" -eq 1 ]; then
      warn "${running} workflow(s) running — continuing anyway (--force)"
    else
      die "${running} workflow(s) are running. Wait, or re-run with --force (costs them one retry attempt)."
    fi
  else
    ok "Nothing in flight"
  fi
}

previous_release() {
  PREVIOUS_COMMIT="$(git rev-parse HEAD)"
  PREVIOUS_TAG="$(grep -E '^INSTANCE_IMAGE_TAG=' "$BACKEND_ENV" 2>/dev/null | cut -d= -f2- || true)"
  PREVIOUS_DIGEST="$(grep -E '^INSTANCE_IMAGE_DIGEST=' "$BACKEND_ENV" 2>/dev/null | cut -d= -f2- || true)"
  PREVIOUS_RELEASE="$(git describe --exact-match --tags --match 'v*' HEAD 2>/dev/null || true)"
  ok "Currently on ${PREVIOUS_COMMIT:0:12}${PREVIOUS_TAG:+, instances on ${PREVIOUS_TAG}}"
}

publish_image() {
  step "Publishing the instance image"
  local tag="$1" image="${REGISTRY}/${IMAGE_REPO}:$1"
  if [ "$LAB" -eq 0 ]; then
    [ -n "$RELEASE_NAME" ] || { warn "only a signed release's image goes to instances, and ${REF} is not one"; return 1; }
    local verified
    verified="$(COSIGN="${COSIGN:-/usr/local/bin/cosign}" PUBLISHED_IMAGE="$PUBLISHED_IMAGE" bash "$VERIFY" image "$RELEASE_NAME" "$NEW_COMMIT")" || return 1
    docker tag "$verified" "$image" || return 1
    docker push -q "$image" >/dev/null || return 1
    ok "${verified} is attested as built by release.yml from ${NEW_COMMIT:0:12} at ${RELEASE_NAME}; pushed as ${image}, whatever the registry held under that tag before"
  elif published "$tag"; then
    ok "the registry already holds ${image}"
  elif [ -n "$PUBLISHED_IMAGE" ] && docker pull -q "${PUBLISHED_IMAGE}:${tag}" >/dev/null 2>&1; then
    docker tag "${PUBLISHED_IMAGE}:${tag}" "$image"
    docker push -q "$image" >/dev/null || return 1
    ok "pulled ${PUBLISHED_IMAGE}:${tag}, the image the Release workflow published, into ${image}"
  else
    local cache=()
    if [ -n "$PREVIOUS_TAG" ] && published "$PREVIOUS_TAG"; then cache=(--cache-from "${REGISTRY}/${IMAGE_REPO}:${PREVIOUS_TAG}"); fi
    DOCKER_BUILDKIT=1 docker build -q --build-arg BUILDKIT_INLINE_CACHE=1 "${cache[@]}" -t "$image" . >/dev/null || return 1
    docker push -q "$image" >/dev/null || return 1
    ok "built and pushed ${image}${PUBLISHED_IMAGE:+ (${PUBLISHED_IMAGE} has no ${tag})}"
  fi
  local digest
  digest="$(registry_digest "$tag")"
  [ -n "$digest" ] || { warn "the registry gives no digest for ${image}"; return 1; }
  set_backend_env INSTANCE_IMAGE_TAG "$tag"
  set_backend_env INSTANCE_IMAGE_DIGEST "$digest"
  ok "instances move to ${tag} (${digest}) the next time they check in (hourly), and refuse any other image under that name"
}

wait_for_backend() {
  wait_for_root_running
}

reload_caddy() {
  while ! CADDY_SAID="$(docker exec nowrinkles-caddy caddy reload --config /etc/caddy/Caddyfile --force 2>&1)"; do
    case "$CADDY_SAID" in
      *"connection refused"*|*"no such file or directory"*)
        [ "$(docker inspect -f '{{.State.Running}}' nowrinkles-caddy 2>/dev/null)" = true ] \
          || { CADDY_SAID="Caddy stopped before it took the $1 Caddyfile: docker logs nowrinkles-caddy says why"; return 1; }
        sleep 1
        ;;
      *) CADDY_SAID="Caddy did not take the $1 Caddyfile: $(printf '%s' "$CADDY_SAID" | tail -n1)"; return 1 ;;
    esac
  done
}

update_caddy() {
  COMPOSE_ENV="$REPO_DIR/.env" npx tsx scripts/root-node/dns.ts setup || { CADDY_SAID="Koala could not set up DNS and certificates for the $1 release; see above"; return 1; }
  docker compose -f docker-compose.caddy.yml up -d || { CADDY_SAID="Caddy's container did not start on the $1 release; see above"; return 1; }
  reload_caddy "$1"
}

update_k3s() {
  bash scripts/root-node/k3s.sh || return 1
  if [ ! -f apps/backend/src/scripts/root-k3s.ts ]; then
    ok "this release predates the check of root's k3s, so its k3s is set up by k3s.sh alone, as that release does"
    return 0
  fi
  npx tsx apps/backend/src/scripts/root-k3s.ts
}

update_telemetry() {
  [ -f scripts/root-node/root-telemetry.sh ] || return 1
  root_services registry && REPO_DIR="$REPO_DIR" COMPOSE_ENV="$REPO_DIR/.env" BACKEND_ENV="$REPO_DIR/$BACKEND_ENV" bash scripts/root-node/root-telemetry.sh
}

reach() { REACHED+=("$1"); }
reached() {
  local piece
  for piece in "${REACHED[@]}"; do [ "$piece" = "$1" ] && return 0; done
  return 1
}

joined() {
  local out="" item
  for item in "$@"; do out="${out:+${out}; }${item}"; done
  printf '%s' "$out"
}

left_as_made() {
  local touched=() piece
  for piece in "${REACHED[@]}"; do [ -n "${PIECE_NAMES[$piece]:-}" ] && touched+=("${PIECE_NAMES[$piece]}"); done
  [ "${#touched[@]}" -eq 0 ] || printf ' Left as %s made them: %s.' "${NEW_COMMIT:0:12}" "$(joined "${touched[@]}")"
}

unbuilt() {
  local service="${SERVICE} still runs ${PREVIOUS_COMMIT:0:12} as it was started, and must not restart before that checkout is built"
  reached restarted && service="${SERVICE} was restarted on ${NEW_COMMIT:0:12} and is not ready"
  die "$1. The rollback stopped: ${PREVIOUS_COMMIT:0:12} is checked out but not built, since $2. ${service}.$(left_as_made) Fix what failed above, then run: bash ${REPO_DIR}/scripts/root-node/update.sh ${PREVIOUS_RELEASE:-${PREVIOUS_COMMIT:0:12}}"
}

CAN_GO_BACK_TS="apps/backend/src/scripts/can-go-back.ts"
CANNOT_GO_BACK=3

can_go_back() {
  local complaint asked=0
  WHY_NOT_BACK=""
  if [ ! -f "$CAN_GO_BACK_TS" ]; then
    ok "The release checked out names no change to root's data that an earlier release cannot run (it has no ${CAN_GO_BACK_TS})"
    return 0
  fi
  complaint="$(mktemp)"
  WHY_NOT_BACK="$(npx tsx "$CAN_GO_BACK_TS" "$1" 2>"$complaint")" || asked=$?
  case "$asked" in
    0) ok "$1 can run root's data as it is now" ;;
    "$CANNOT_GO_BACK") WHY_NOT_BACK="${WHY_NOT_BACK//$'\n'/. }" ;;
    *) WHY_NOT_BACK="$(cat "$complaint")"; asked=1 ;;
  esac
  rm -f "$complaint"
  return "$asked"
}

data_runs_on_release() {
  local asked=0
  step "Asking whether ${REF} can run root's data"
  can_go_back "$REF" || asked=$?
  case "$asked" in
    0) return 0 ;;
    "$CANNOT_GO_BACK") die "Refusing ${REF}: it cannot run root's data as it is now. ${WHY_NOT_BACK}. Nothing was changed, and root stays on ${PREVIOUS_RELEASE:-${PREVIOUS_COMMIT:0:12}}. Root goes forward from here: what is wrong on this release is fixed by a release after it. The only way back to ${REF} is to restore a backup of root made before this happened (docs/runbook.md, Restoring root from backup), which takes back everything root recorded since." ;;
    *) die "Could not ask the release root runs whether ${REF} can run root's data: ${WHY_NOT_BACK}. Nothing was changed." ;;
  esac
}

kept_forward() {
  local why="$1" before="${PREVIOUS_RELEASE:-${PREVIOUS_COMMIT:0:12}}" reason next service
  if [ "$2" -eq "$CANNOT_GO_BACK" ]; then
    reason="${before} cannot run root's data as ${NEW_COMMIT:0:12} left it. ${WHY_NOT_BACK}"
    next="Root goes forward from here: move it onto a release that fixes what failed above (bash ${REPO_DIR}/scripts/root-node/release-watch.sh <its tag>). The only way back to ${before} is to restore a backup of root made before this update (docs/runbook.md, Restoring root from backup), which takes back everything root recorded since."
  else
    reason="${NEW_COMMIT:0:12} could not be asked whether ${before} can run root's data as it left it (${WHY_NOT_BACK}), and root goes back only to a release known to run its data"
    next="Once the question can be answered, bash ${REPO_DIR}/scripts/root-node/update.sh ${before} asks it again and goes back if root may."
  fi
  service="${SERVICE} still runs ${PREVIOUS_COMMIT:0:12} as it was started; a restart would start it on ${NEW_COMMIT:0:12}'s files, which this update did not finish setting up"
  reached restarted && service="${SERVICE} was restarted on ${NEW_COMMIT:0:12} and is not ready"
  die "${why}. Root was not rolled back: ${reason}. ${REPO_DIR} holds ${NEW_COMMIT:0:12}'s files, and nothing of ${before} was put back. ${service}.$(left_as_made) ${next}"
}

roll_back() {
  local why="$1" said left=() piece asked=0
  if reached seed; then
    can_go_back "${PREVIOUS_RELEASE:-$PREVIOUS_COMMIT}" || asked=$?
    [ "$asked" -eq 0 ] || kept_forward "$why" "$asked"
  fi
  warn "${why} — rolling back to ${PREVIOUS_COMMIT:0:12}"
  git clean -fdqX packages/cdktf-infra/.gen
  said="$(git checkout --detach "$PREVIOUS_COMMIT" 2>&1)" \
    || die "${why}. The rollback stopped: ${REPO_DIR} could not go back to ${PREVIOUS_COMMIT:0:12} (${said}), so it holds ${NEW_COMMIT:0:12}'s files; nothing of the previous release was put back"
  ensure_cdktf_bindings || unbuilt "$why" "its CDKTF bindings could not be made"
  install_dependencies || unbuilt "$why" "its packages did not install"
  npm run build --silent || unbuilt "$why" "it did not build"
  for piece in "${REACHED[@]}"; do
    case "$piece" in
      harden)
        if [ -f scripts/root-node/harden-host.sh ]; then LAB="$LAB" bash scripts/root-node/harden-host.sh || left+=("${PIECE_NAMES[harden]}"); fi ;;
      image)
        [ -n "$PREVIOUS_TAG" ] && set_backend_env INSTANCE_IMAGE_TAG "$PREVIOUS_TAG"
        [ -n "$PREVIOUS_DIGEST" ] && set_backend_env INSTANCE_IMAGE_DIGEST "$PREVIOUS_DIGEST" ;;
      seed)
        npx tsx apps/backend/src/scripts/seed-all.ts || left+=("${PREVIOUS_COMMIT:0:12}'s catalogues, whose seed failed")
        left+=("Mongo keeps what ${NEW_COMMIT:0:12}'s seeding and migrations wrote") ;;
      units) install_units || left+=("${PIECE_NAMES[units]}") ;;
      caddy) update_caddy previous || left+=("${PIECE_NAMES[caddy]} (${CADDY_SAID})") ;;
      temporal) update_temporal || left+=("${PIECE_NAMES[temporal]}") ;;
      mongo) root_services mongo || left+=("${PIECE_NAMES[mongo]}") ;;
      k3s) update_k3s || left+=("${PIECE_NAMES[k3s]}") ;;
      telemetry) update_telemetry || left+=("${PIECE_NAMES[telemetry]}") ;;
      mail) docker compose -f docker-compose.mail.yml up -d || left+=("${PIECE_NAMES[mail]}") ;;
    esac
  done
  local ready=""
  if reached restarted; then
    if systemctl restart "$SERVICE" && wait_for_backend; then
      ready=" Root says it is ready on ${PREVIOUS_COMMIT:0:12}."
    else
      ready=" But root did not say it is ready on the previous release either; check: journalctl -u ${SERVICE} -n 100."
    fi
  fi
  if [ "${#left[@]}" -gt 0 ]; then
    die "${why}. Rolled back to ${PREVIOUS_COMMIT:0:12}${PREVIOUS_TAG:+, instances stay on ${PREVIOUS_TAG}}, but these are left as the new release made them: $(joined "${left[@]}").${ready}"
  fi
  die "${why}. Rolled back to ${PREVIOUS_COMMIT:0:12}${PREVIOUS_TAG:+, instances stay on ${PREVIOUS_TAG}}.${ready}"
}

restart_and_check() {
  step "Restarting ${SERVICE}"
  systemctl restart "$SERVICE"
  step "Waiting for it to come back"
  if wait_for_backend; then
    ok "Root says it is ready, and its host worker that it runs"
    return 0
  fi
  return 1
}

snapshot() {
  local token server_id
  step "Taking a snapshot"
  token="${HCLOUD_TOKEN:-$(grep -E '^HCLOUD_TOKEN=' "$REPO_DIR/apps/backend/.env" 2>/dev/null | cut -d= -f2- || true)}"
  if [ -z "$token" ]; then
    ok "No snapshot step for this provider; its own backups (OVH's backup option) keep the disaster copy"
    return 0
  fi
  server_id="$(curl -s -m 5 http://169.254.169.254/hetzner/v1/metadata/instance-id || true)"
  if [ -z "$server_id" ]; then
    warn "Not a Hetzner VM, or metadata unavailable — skipping snapshot"
    return 0
  fi
  if curl -sf -m 30 -X POST "https://api.hetzner.cloud/v1/servers/${server_id}/actions/create_image" \
      -H "Authorization: Bearer ${token}" -H 'Content-Type: application/json' \
      -d "{\"type\":\"snapshot\",\"description\":\"pre-update ${PREVIOUS_COMMIT:0:12} $(date -u +%FT%TZ)\"}" \
      >/dev/null; then
    ok "Snapshot requested (restoring it would also roll back tenant data — see header)"
  else
    warn "Snapshot request failed — continuing"
  fi
}

release_to_run() {
  step "Fetching"
  git fetch --all --tags --prune
  REF="${TARGET_REF:-origin/main}"
  RELEASE_NAME=""
  if git rev-parse -q --verify "refs/tags/${REF}" >/dev/null; then
    if [ "$LAB" -eq 0 ]; then
      RELEASE_SIGNERS="$SIGNERS" bash "$VERIFY" adopt "$REPO_DIR" "$REF" >/dev/null || die "Refusing ${REF}: root moves only onto a release signed by a key in ${SIGNERS}"
      ok "${REF} is signed by a release key root trusts, and root trusts the signers it names from here on"
    elif [ -s "$SIGNERS" ]; then
      RELEASE_SIGNERS="$SIGNERS" bash "$VERIFY" tag "$REPO_DIR" "$REF" >/dev/null || die "Refusing ${REF}: root moves only onto a release signed by a key in ${SIGNERS}"
      ok "${REF} is signed by a release key root trusts; a lab keeps the signers it was given"
    fi
    RELEASE_NAME="$REF"
  elif [ "$LAB" -eq 0 ]; then
    die "Refusing ${REF}: root moves only onto a signed release tag. Name one (bash scripts/root-node/release-watch.sh <tag>), or roll back with update.sh <the tag it ran before>."
  fi
}

check_out_release() {
  local piece
  git rev-parse -q --verify "${REF}^{commit}" >/dev/null || die "Could not check out '${REF}': this root's repository has no such commit. Nothing was changed."
  for piece in harden-host.sh k3s.sh checks.sh units.sh root-telemetry.sh dns.ts; do
    git cat-file -e "${REF}:scripts/root-node/${piece}" 2>/dev/null || die "Refusing ${REF}: it has no scripts/root-node/${piece}, which root's update runs. Nothing was changed."
  done
  git clean -fdqX packages/cdktf-infra/.gen
  git checkout --detach "$REF" || die "Could not check out '${REF}'"
  NEW_COMMIT="$(git rev-parse HEAD)"
  RELEASE_TAG="$(git rev-parse --short=12 HEAD)"
  ensure_cdktf_bindings || roll_back "Could not generate the CDKTF bindings ${REF} needs"
}

already_current() {
  ok "Already on ${NEW_COMMIT:0:12}"
  headscale_key_renew "$BACKEND_ENV" || die "Root's Headscale API key could not be renewed; see above"
  if ! { published "$RELEASE_TAG" && [ "$PREVIOUS_TAG" = "$RELEASE_TAG" ]; }; then
    publish_image "$RELEASE_TAG" || die "Could not build or push the instance image"
  elif [ "$HEADSCALE_KEY_RENEWED" = 0 ]; then
    ok "and its image is published — nothing to do"
    return 0
  fi
  if systemctl is-active --quiet "$SERVICE"; then
    restart_and_check || die "The backend did not come back after restarting with INSTANCE_IMAGE_TAG=${RELEASE_TAG}. Check: journalctl -u ${SERVICE} -n 100"
  else
    ok "${SERVICE} is not running; it serves ${RELEASE_TAG} once started"
  fi
  headscale_key_retire || die "Root runs on its new Headscale API key, but the one it used before still works until it expires; see above"
}

people_domain_for_caddy() {
  local held
  grep -q '^INGRESS_DOMAIN=' .env && return 0
  held="$(grep '^INGRESS_DOMAIN=' "$BACKEND_ENV" | cut -d= -f2- || true)"
  if [ -n "$held" ]; then
    echo "INGRESS_DOMAIN=${held}" >> .env
    ok "Caddy serves people's addresses under ${held}, as the backend gives them"
  fi
}

main() {
  set -euo pipefail
  update_arguments "$@"
  [ "$(id -u)" -eq 0 ] || die "Run as root — this restarts a systemd unit."
  [ -d "$REPO_DIR/.git" ] || die "No repo at ${REPO_DIR}. Run bootstrap.sh first."
  cd "$REPO_DIR"
  root_libraries
  root_kind
  release_helpers
  work_in_flight
  previous_release
  snapshot
  watch_update_begins
  release_to_run
  data_runs_on_release
  check_out_release
  if [ "$NEW_COMMIT" = "$PREVIOUS_COMMIT" ]; then
    already_current
    exit 0
  fi
  ok "Now on ${NEW_COMMIT:0:12} ($(git log -1 --format=%s | cut -c1-60))"

  step "Keeping the host's settings"
  reach harden
  LAB="$LAB" bash scripts/root-node/harden-host.sh || roll_back "The host's settings of ${REF} did not apply; the step that failed says why above"
  reach k3s
  bash scripts/root-node/k3s.sh || roll_back "Root's k3s did not take this release's settings; the step that failed says why above"

  step "Building"
  { install_dependencies && bash scripts/root-node/checks.sh; } || roll_back "Build, typecheck or lint failed; the service was never interrupted"
  ok "Build, typecheck and lint clean"

  reach image
  if ! publish_image "$RELEASE_TAG"; then
    [ "$LAB" -eq 0 ] && roll_back "The release's image could not be verified; root runs a release only with the image GitHub attested for it"
    warn "could not build or push the instance image — instances stay on the version they run"
  fi

  step "Seeding catalogues"
  reach seed
  npx tsx apps/backend/src/scripts/seed-all.ts || roll_back "The catalogues did not seed; the step that failed says why above"

  step "Installing this release's units"
  reach units
  install_units || roll_back "This release's units did not install; the step that failed says why above"

  step "Updating Caddy"
  people_domain_for_caddy
  reach caddy
  update_caddy new || roll_back "$CADDY_SAID"

  step "Updating Temporal"
  ensure_platform_keys
  . scripts/root-node/root-settings.sh
  ensure_root_settings "$BACKEND_ENV" "$REPO_DIR" "$REPO_DIR/.env" || roll_back "Root's settings could not be completed; see above"
  reach temporal
  update_temporal || roll_back "Temporal did not come back with this release's settings; the step that failed says why above"
  ok "Temporal answers only what this release's processes sign"

  step "Updating Mongo"
  reach mongo
  root_services mongo || roll_back "Mongo did not come back with this release's settings; the step that failed says why above"
  ok "Mongo runs as a replica set, so Koala can follow its records as they change"

  step "Updating root's k3s"
  update_k3s || roll_back "Root's k3s did not take this release's settings, or is not ready to use; the step that failed says why above"

  step "Measuring root: the cluster's monitoring, the exporters and the host collector"
  reach telemetry
  update_telemetry || roll_back "The registry or root's measuring did not come back with this release's settings; see above"
  listens_privately "$(grep -E '^REGISTRY_MESH_BIND=' .env | cut -d= -f2-)" || roll_back "Root answers beyond loopback and the mesh on a port only its own processes may use; see above"
  ok "Mongo, Temporal, Headscale and the registry listen on 127.0.0.1, machines read the registry on root's mesh address alone"

  step "Renewing root's Headscale API key"
  headscale_key_renew "$BACKEND_ENV" || roll_back "Root's Headscale API key could not be renewed; see above"

  step "Restarting ${SERVICE}"
  reach restarted
  systemctl restart "$SERVICE" || roll_back "${SERVICE} did not restart"

  step "Updating the mail server"
  reach mail
  docker compose -f docker-compose.mail.yml up -d || roll_back "The mail server did not start with this release's settings; see above"

  step "Waiting for it to come back"
  wait_for_backend || roll_back "Root did not say it is ready on ${NEW_COMMIT:0:12}"
  ok "Root says it is ready, and its host worker that it runs"
  headscale_key_retire || die "Root is updated and runs on its new Headscale API key, but the one it used before still works until it expires; see above"

  echo
  echo -e "${GREEN}Updated${NC} ${PREVIOUS_COMMIT:0:12} → ${NEW_COMMIT:0:12}"
  echo "  Roll back with:  bash scripts/root-node/update.sh ${PREVIOUS_RELEASE:-${PREVIOUS_COMMIT:0:12}}"
  echo "  Logs:            journalctl -u ${SERVICE} -f"
}

if [[ "${BASH_SOURCE[0]}" == "$0" ]]; then main "$@"; fi
