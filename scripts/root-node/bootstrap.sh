#!/usr/bin/env bash

HERE="$(dirname "${BASH_SOURCE[0]}")"
DOMAIN="${DOMAIN:-nowrinkles.dev}"
APP_DOMAIN="${APP_DOMAIN:-app.${DOMAIN}}"
MESH_DOMAIN="${MESH_DOMAIN:-mesh.${DOMAIN}}"
ACME_EMAIL="${ACME_EMAIL:-admin@${DOMAIN}}"
REPO_DIR="${REPO_DIR:-/opt/nowrinkles}"
CERTIFICATES="${CERTIFICATES:-}"
PUBLIC_URL="${PUBLIC_URL:-https://${APP_DOMAIN}}"
LAB_CA=/etc/pki/ca-trust/source/anchors/koala-lab.crt
SIGNERS=/etc/koala/release-signers
SYSTEMD=/etc/systemd/system

GREEN='\033[0;32m'; YELLOW='\033[1;33m'; RED='\033[0;31m'; NC='\033[0m'
ok()   { echo -e "  ${GREEN}✅${NC} $1"; }
warn() { echo -e "  ${YELLOW}⚠${NC}  $1"; }
die()  { echo -e "  ${RED}❌${NC} $1"; exit 1; }
step() { echo -e "\n${GREEN}▶${NC} $1"; }

registered() { echo "$1" | awk -F. '{ print $(NF-1) "." $NF }'; }

wanted_settings() {
  [ -z "${ROOT_TLS:-}" ] || die "ROOT_TLS is no longer read; set CERTIFICATES=internal (a lab) or CERTIFICATES=acme instead, and DOMAIN_DNS and INGRESS_DNS where a zone's nameservers do not name its DNS provider"
  CERTIFICATES="${CERTIFICATES:-acme}"
  case "$CERTIFICATES" in
    acme|internal) ;;
    *) die "CERTIFICATES is acme (Let's Encrypt, proved over the people's domain's DNS provider) or internal (a lab: Caddy's own authority, no public DNS)" ;;
  esac
  LAB="$(bash "${HERE}/lab.sh" "$CERTIFICATES" "$DOMAIN" 2>&1)" || die "$LAB"
  export CERTIFICATES
  if [ -z "${INGRESS_DOMAIN:-}" ]; then
    if [ "$LAB" -eq 1 ]; then INGRESS_DOMAIN="$DOMAIN"; else INGRESS_DOMAIN=nowrinkles.app; fi
  fi
  if [ "$LAB" -eq 0 ] && [ "$(registered "$INGRESS_DOMAIN")" = "$(registered "$DOMAIN")" ]; then
    die "INGRESS_DOMAIN (${INGRESS_DOMAIN}) must be a different registered domain from DOMAIN (${DOMAIN}): people's instances and apps under root's own domain are the same site as root, so a page anyone deploys could send requests with a visitor's root session"
  fi
  return 0
}

said_hello() {
  echo "Bootstrapping the No Wrinkles root node"
  echo "  on:   ${SYSTEM}"
  if [ "$LAB" -eq 1 ]; then echo "  lab:  CERTIFICATES=internal — no public DNS, Caddy's own certificate authority"; fi
  echo "  app:  https://${APP_DOMAIN}"
  echo "  mesh: https://${MESH_DOMAIN}"
  echo "  people's instances and apps: https://*.${INGRESS_DOMAIN}"
  echo "  repo: ${REPO_DIR}"
}

lab_names_here() {
  local name resolved local_addresses
  local_addresses=" $(hostname -I) "
  for name in "$APP_DOMAIN" "$MESH_DOMAIN"; do
    resolved="$(getent ahostsv4 "$name" | awk '{print $1}' | head -1)"
    [ -n "$resolved" ] || die "${name} does not resolve on this host. A lab has no public DNS: point it at this machine in /etc/hosts and re-run."
    case "$local_addresses" in
      *" ${resolved} "*) ok "${name} → ${resolved} (this host)" ;;
      *) die "${name} resolves to ${resolved}, which is not an address of this host (${local_addresses})." ;;
    esac
  done
  PUBLIC_IP="$resolved"
  warn "*.${INGRESS_DOMAIN} is not checked in a lab; whoever reaches this root resolves every name under it to this host themselves"
}

public_address() {
  step "Checking DNS"
  if [ "$LAB" -eq 1 ]; then
    lab_names_here
  else
    PUBLIC_IP="$(curl -s -m 10 https://api.ipify.org || true)"
    [ -n "$PUBLIC_IP" ] || die "Could not determine this host's public IP."
    ok "This host is ${PUBLIC_IP}"
  fi
}

the_platform() {
  step "Fetching the platform"
  if [ ! -d "$REPO_DIR/.git" ]; then
    git clone https://github.com/Luno89/provisioning.git "$REPO_DIR"
    ok "Cloned to ${REPO_DIR}"
  else
    git -C "$REPO_DIR" fetch --tags --prune -q || warn "Could not fetch — leaving the working tree alone"
    ok "Repo fetched"
  fi
  cd "$REPO_DIR"
}

release_signers() {
  if [ -s "$SIGNERS" ]; then
    ok "root trusts releases signed by $(bash scripts/root-node/verify-release.sh fingerprints "$SIGNERS" | paste -sd, -), from ${SIGNERS}, which only a release they sign changes"
  elif [ "$LAB" -eq 0 ]; then
    die "root trusts no release signers: ${SIGNERS} is missing. Install root with install-root.sh, which names the keys it trusts and writes them there."
  elif [ -s scripts/root-node/release-signers ]; then
    install -d -m 755 "$(dirname "$SIGNERS")"
    install -m 644 scripts/root-node/release-signers "$SIGNERS"
    ok "a lab trusts the release signers its checkout names: $(bash scripts/root-node/verify-release.sh fingerprints "$SIGNERS" | paste -sd, -)"
  else
    warn "a lab without release signers checks no tag's signature until ${SIGNERS} is written"
  fi
}

signed_release() {
  local release
  [ "$LAB" -eq 0 ] || return 0
  release="$(git tag --list 'v*' --sort=-v:refname | head -1)"
  [ -n "$release" ] || die "there is no release tag yet; make one with npm run release"
  bash scripts/root-node/verify-release.sh tag "$REPO_DIR" "$release" >/dev/null || die "${release} is not signed by a key in ${SIGNERS}"
  git checkout -q --detach "$release"
  ok "on ${release}, signed by a release key root trusts"
}

built() {
  npm ci --ignore-scripts && node scripts/fix-dnd-kit-hoisting.js
  npm run build
  ok "Frontend built"
}

answered_by() {
  local name="$1" server="$2" resolved
  resolved="$(dig +short A "$name" "@${server}" | tail -1)"
  [ -n "$resolved" ] || echo "  waiting for ${server} to answer for ${name}" >&2
  until [ -n "$resolved" ]; do
    sleep 2
    resolved="$(dig +short A "$name" "@${server}" | tail -1)"
  done
  echo "$resolved"
}

domains_here() {
  local pair name zone server resolved
  [ "$LAB" -eq 0 ] || return 0
  step "Pointing the domains at this host"
  npx tsx scripts/root-node/root-records.ts "$DOMAIN" "$INGRESS_DOMAIN" "$PUBLIC_IP" || die "The domains could not be pointed at this host; see above."
  for pair in "${APP_DOMAIN} ${DOMAIN}" "${MESH_DOMAIN} ${DOMAIN}" "wildcard-probe.${INGRESS_DOMAIN} ${INGRESS_DOMAIN}"; do
    name="${pair% *}"
    zone="${pair#* }"
    server="$(dig +short NS "$zone" @1.1.1.1 | head -1)"
    [ -n "$server" ] || die "${zone} has no nameservers"
    resolved="$(answered_by "$name" "$server")"
    [ "$resolved" = "$PUBLIC_IP" ] || die "${name} resolves to ${resolved}, not ${PUBLIC_IP}. If this is Cloudflare, set the record to DNS-only (grey cloud)."
    ok "${name} → ${resolved} (${server})"
  done
}

platform_keys() {
  local KEY_NAME
  [ -f "$ENV_FILE" ] || install -m 600 /dev/null "$ENV_FILE"
  grep -q '^NODE_ENV=' "$ENV_FILE" || echo "NODE_ENV=production" >> "$ENV_FILE"
  for KEY_NAME in SESSION_KEY DATA_KEY PAYLOAD_KEY EGRESS_KEY TEMPORAL_KEY; do
    if grep -qE "^${KEY_NAME}=.{32,}$" "$ENV_FILE"; then
      ok "${KEY_NAME} kept"
    else
      sed -i "/^${KEY_NAME}=/d" "$ENV_FILE"
      echo "${KEY_NAME}=$(openssl rand -hex 32)" >> "$ENV_FILE"
      ok "${KEY_NAME} generated"
    fi
  done
  if grep -qE '^ROOT_IDENTITY_KEY=.+$' "$ENV_FILE"; then
    ok "ROOT_IDENTITY_KEY kept"
  else
    sed -i '/^ROOT_IDENTITY_KEY=/d' "$ENV_FILE"
    echo "ROOT_IDENTITY_KEY=$(openssl genpkey -algorithm ed25519 | base64 -w0)" >> "$ENV_FILE"
    ok "ROOT_IDENTITY_KEY generated"
  fi
  if grep -qE '^ROOT_APP_SIGNING_KEY=.+$' "$ENV_FILE"; then
    ok "ROOT_APP_SIGNING_KEY kept"
  else
    sed -i '/^ROOT_APP_SIGNING_KEY=/d' "$ENV_FILE"
    echo "ROOT_APP_SIGNING_KEY=$(openssl genpkey -algorithm RSA -pkeyopt rsa_keygen_bits:3072 | base64 -w0)" >> "$ENV_FILE"
    ok "ROOT_APP_SIGNING_KEY generated"
  fi
  grep -q '^ROLE=' "$ENV_FILE" || echo "ROLE=root" >> "$ENV_FILE"
  if ! grep -qE '^ADMIN_SETUP_CODE=.+$' "$ENV_FILE"; then
    sed -i '/^ADMIN_SETUP_CODE=/d' "$ENV_FILE"
    echo "ADMIN_SETUP_CODE=$(openssl rand -hex 16)" >> "$ENV_FILE"
  fi
}

set_env() {
  grep -q "^$1=" "$ENV_FILE" && sed -i "s|^$1=.*|$1=$2|" "$ENV_FILE" || echo "$1=$2" >> "$ENV_FILE"
}

compose_settings() {
  local pair key
  [ -f "$COMPOSE_ENV" ] || install -m 600 /dev/null "$COMPOSE_ENV"
  if ! grep -q '^MONGO_ROOT_PASSWORD=' "$COMPOSE_ENV"; then
    echo "MONGO_ROOT_PASSWORD=$(openssl rand -hex 24)" >> "$COMPOSE_ENV"
    ok "Generated a Mongo root password"
  fi
  MONGO_ROOT_PASSWORD="$(grep '^MONGO_ROOT_PASSWORD=' "$COMPOSE_ENV" | cut -d= -f2-)"
  grep -q '^PLATFORM_BIND=' "$COMPOSE_ENV" || echo "PLATFORM_BIND=127.0.0.1" >> "$COMPOSE_ENV"
  for pair in "DOMAIN=${DOMAIN}" "INGRESS_DOMAIN=${INGRESS_DOMAIN}" "APP_DOMAIN=${APP_DOMAIN}" "MESH_DOMAIN=${MESH_DOMAIN}" "ACME_EMAIL=${ACME_EMAIL}"; do
    key="${pair%%=*}"
    grep -q "^${key}=" "$COMPOSE_ENV" && sed -i "s|^${key}=.*|${pair}|" "$COMPOSE_ENV" || echo "$pair" >> "$COMPOSE_ENV"
  done
}

backend_settings() {
  COMPOSE_ENV="$COMPOSE_ENV" npx tsx scripts/root-node/dns.ts setup || die "Koala cannot set up DNS and certificates; see above."
  set_env MONGO_URI "mongodb://admin:${MONGO_ROOT_PASSWORD}@127.0.0.1:27017/provisioning?authSource=admin"
  set_env MESH_LOGIN_SERVER "https://${MESH_DOMAIN}"
  set_env APP_DOMAIN "$APP_DOMAIN"
  set_env MESH_DOMAIN "$MESH_DOMAIN"
  set_env ACME_EMAIL "$ACME_EMAIL"
  set_env INGRESS_DOMAIN "$INGRESS_DOMAIN"
  set_env PUBLIC_URL "$PUBLIC_URL"
  ok "MESH_LOGIN_SERVER=https://${MESH_DOMAIN} — this is what activates mesh join"
  ok "INGRESS_DOMAIN=${INGRESS_DOMAIN} — people's instances at <name>.${INGRESS_DOMAIN}, their apps at <app>-<name>.${INGRESS_DOMAIN}"
  ok "PUBLIC_URL=${PUBLIC_URL} — OAuth redirects and Secure cookies key off this"
  BACKEND_ENV="$ENV_FILE" PUBLIC_URL="$PUBLIC_URL" npx tsx scripts/root-node/sign-in.ts setup || die "Koala cannot set up sign-in with these providers; see above."
  set_env MAIL_SMTP_URL "smtp://127.0.0.1:2525"
  set_env MAIL_FROM "alerts@${DOMAIN}"
  ok "MAIL_SMTP_URL — alerts are emailed from alerts@${DOMAIN} through this host's own mail server"
}

headscale_settings() {
  local config="$REPO_DIR/headscale/config/config.yaml"
  step "Pointing Headscale at a reachable address"
  sed -i "s|^server_url:.*|server_url: https://${MESH_DOMAIN}|" "$config"
  ok "server_url: https://${MESH_DOMAIN}"
  if [ "${LAB:-0}" -eq 1 ]; then
    sed -i "s|^    enabled:.*|    enabled: true|" "$config"
    [ -n "${PUBLIC_IP:-}" ] && sed -i "s|^    ipv4:.*|    ipv4: ${PUBLIC_IP}|" "$config"
    sed -i "s|^  urls:.*|  urls: []|" "$config"
    sed -i "s|^  auto_update_enabled:.*|  auto_update_enabled: false|" "$config"
    ok "lab Headscale uses its embedded DERP (no internet required)"
  else
    sed -i "s|^    enabled:.*|    enabled: false|" "$config"
    sed -i 's|^  urls:.*|  urls: ["https://controlplane.tailscale.com/derpmap/default"]|' "$config"
    sed -i "s|^  auto_update_enabled:.*|  auto_update_enabled: true|" "$config"
    ok "DERP map from controlplane.tailscale.com"
  fi
  grep -q "acl.hujson" "$config" || die "Headscale policy path is unset — tenants would not be isolated. See headscale/config/acl.hujson."
  ok "ACL policy is wired up"
}

caddy_authority_trusted() {
  local authority
  authority="$(mktemp)"
  until docker cp nowrinkles-caddy:/data/caddy/pki/authorities/local/root.crt "$authority" 2>/dev/null; do
    running nowrinkles-caddy || die "Caddy is not running: docker logs nowrinkles-caddy, and /var/log/koala-caddy/caddy.log"
    sleep 1
  done
  bash scripts/root-node/lab-trust.sh "$authority" || die "this lab host could not trust Caddy's own certificate authority; the step says why above"
  rm -f "$authority"
  systemctl restart tailscaled
  ok "this host and its tailscaled trust Caddy's own certificate authority (${LAB_CA})"
}

services() {
  step "Starting services"
  npx tsx apps/backend/src/scripts/root-services.ts --compose "docker compose" mongo temporal headscale caddy \
    || die "root's services did not all start; the step that failed says why above"
  docker compose -f docker-compose.mail.yml up -d
  ok "Mongo, Temporal, Headscale, Caddy and the mail server running"
  if [ "$LAB" -eq 1 ]; then caddy_authority_trusted; fi
}

mail_setup() {
  step "Setting up email"
  until docker exec nowrinkles-mail test -s /var/lib/dkim/koala.txt; do
    running nowrinkles-mail || die "the mail server stopped before it made its DKIM key: docker logs nowrinkles-mail says why"
    sleep 1
  done
  if [ "$LAB" -eq 1 ]; then
    warn "no public DNS in a lab, so the mail records are not published; the DKIM record would be:"
    docker exec nowrinkles-mail cat /var/lib/dkim/koala.txt | sed 's/^/      /'
  else
    docker exec nowrinkles-mail cat /var/lib/dkim/koala.txt \
      | COMPOSE_ENV="$COMPOSE_ENV" npx tsx scripts/root-node/mail-dns.ts "$DOMAIN" "$PUBLIC_IP" \
      || die "The mail DNS records could not be set; see above."
  fi
  if [ "$LAB" -eq 0 ]; then
    COMPOSE_ENV="$COMPOSE_ENV" npx tsx scripts/root-node/mail-check.ts "$DOMAIN" --ip "$PUBLIC_IP" \
      || warn "root's mail could not be checked; its admin page checks again at ${PUBLIC_URL}/#/mail"
  elif nc -z -w 5 gmail-smtp-in.l.google.com 25 2>/dev/null; then
    ok "Outbound port 25 is open, so mail goes straight to recipients"
  else
    warn "Outbound port 25 looks blocked (Hetzner blocks it on new servers until you ask). Ask your host to open it, or set MAIL_RELAYHOST=[host]:587 in ${COMPOSE_ENV} and run: docker compose -f docker-compose.mail.yml up -d"
  fi
}

running() {
  [ "$(docker inspect -f '{{.State.Running}}' "$1" 2>/dev/null)" = true ]
}

mesh_answers() {
  local waited=0
  until curl -sf -m 5 "https://${MESH_DOMAIN}/health" >/dev/null 2>&1; do
    running nowrinkles-caddy || { MESH_SILENT="Caddy is not running (docker logs nowrinkles-caddy, and /var/log/koala-caddy/caddy.log)"; return 1; }
    running provisioning-headscale || { MESH_SILENT="Headscale is not running (docker logs provisioning-headscale)"; return 1; }
    waited=$((waited + 5))
    if [ $((waited % 60)) -eq 0 ]; then echo "  still waiting for https://${MESH_DOMAIN} to answer (${waited}s): Caddy may still be getting its certificate"; fi
    sleep 5
  done
}

on_own_mesh() {
  local root_user_id root_key
  step "Joining this node to its own mesh"
  if ! tailscale ip -4 >/dev/null 2>&1; then
    mesh_answers || die "https://${MESH_DOMAIN} will not answer: ${MESH_SILENT}"
    docker exec provisioning-headscale headscale users create platform-root >/dev/null 2>&1 || true
    root_user_id="$(docker exec provisioning-headscale headscale users list -o json | node -e 'let s="";process.stdin.on("data",(d)=>s+=d).on("end",()=>{const u=JSON.parse(s).find((x)=>x.name==="platform-root");if(!u)process.exit(1);console.log(u.id)})')"
    root_key="$(docker exec provisioning-headscale headscale preauthkeys create --user "$root_user_id" --tags tag:platform --expiration 10m -o json | node -e 'let s="";process.stdin.on("data",(d)=>s+=d).on("end",()=>console.log(JSON.parse(s).key))')"
    MESH_AUTHKEY="$root_key" bash "$REPO_DIR/scripts/root-node/join-mesh.sh" "https://${MESH_DOMAIN}" nowrinkles-root >/dev/null \
      || die "this node could not join its own mesh at https://${MESH_DOMAIN}"
  fi
  ROOT_MESH_IP="$(tailscale ip -4 | head -n1)"
  [ -n "$ROOT_MESH_IP" ] || die "this node did not get a mesh address"
}

headscale_api_key() {
  . scripts/root-node/headscale-key.sh
  headscale_key_renew "$ENV_FILE" || die "root's Headscale API key could not be made; see above"
  if [ -n "$HEADSCALE_KEY_RETIRE" ] && systemctl is-active --quiet nowrinkles.service; then
    systemctl restart nowrinkles.service || die "nowrinkles did not restart onto its new Headscale API key"
  fi
  headscale_key_retire || die "the Headscale API key root used before still works until it expires; see above"
  ok "the backend reaches Headscale with its own API key, never through Docker"
  ok "on the mesh as ${ROOT_MESH_IP} (tag:platform)"
}

registry() {
  step "Starting the image registry for instances"
  grep -q '^REGISTRY_MESH_BIND=' "$COMPOSE_ENV" && sed -i "s|^REGISTRY_MESH_BIND=.*|REGISTRY_MESH_BIND=${ROOT_MESH_IP}|" "$COMPOSE_ENV" || echo "REGISTRY_MESH_BIND=${ROOT_MESH_IP}" >> "$COMPOSE_ENV"
  set_env INSTANCE_REGISTRY "${ROOT_MESH_IP}:5001"
  npx tsx apps/backend/src/scripts/root-services.ts --compose "docker compose" registry \
    || die "the image registry did not start; the step that failed says why above"
  ok "machines pull from ${ROOT_MESH_IP}:5001 over the mesh; root pushes to 127.0.0.1:5000"
  . scripts/root-node/listening.sh
  listens_privately "$ROOT_MESH_IP" || die "root answers beyond loopback and the mesh on a port only its own processes may use; see above"
  ok "Mongo, Temporal, Headscale and the registry listen on 127.0.0.1, machines read the registry on ${ROOT_MESH_IP} alone"
}

cluster() {
  step "Seeding catalogues"
  npx tsx apps/backend/src/scripts/seed-all.ts
  ok "Catalogues seeded"
  step "Creating the management cluster"
  bash "$REPO_DIR/scripts/root-node/k3s.sh" || die "the management cluster did not come up; the step that failed says why above"
  npx tsx apps/backend/src/scripts/root-k3s.ts || die "root's k3s is not ready to use; the step that failed says why above"
  KOALA_ROOT_NODE=1 bash scripts/ensure-cluster.sh || warn "ensure-cluster.sh reported a problem — check before provisioning"
}

release_watch() {
  if [ "$LAB" -eq 1 ]; then
    warn "a lab follows no published releases: update it with update.sh"
    return 0
  fi
  step "Following published releases"
  cat > "${SYSTEMD}/koala-release-watch.service" <<UNIT
[Unit]
Description=Move root onto a newer published release
After=nowrinkles.service network-online.target

[Service]
Type=oneshot
Environment=REPO_DIR=${REPO_DIR}
ExecStart=/bin/bash ${REPO_DIR}/scripts/root-node/release-watch.sh
UNIT
  cat > "${SYSTEMD}/koala-release-watch.timer" <<UNIT
[Unit]
Description=Look for a newer published release every hour

[Timer]
OnBootSec=15min
OnUnitActiveSec=1h
Persistent=true

[Install]
WantedBy=timers.target
UNIT
  systemctl daemon-reload
  systemctl enable koala-release-watch.timer
  ok "koala-release-watch.timer looks for a newer release every hour (systemctl disable --now koala-release-watch.timer to stop)"
}

verified() {
  step "Verifying"
  if mesh_answers; then
    ok "https://${MESH_DOMAIN} is serving with a valid certificate"
  else
    warn "https://${MESH_DOMAIN} will not answer: ${MESH_SILENT}"
  fi
}

next_steps() {
  echo
  echo "Next:"
  echo "  1. systemctl start nowrinkles && bash scripts/root-node/root-ready.sh wait   (it ends once root says it is ready and its host worker that it runs)"
  if [ "$LAB" -eq 1 ]; then
    echo "  2. Publish the first instance image:  bash scripts/root-node/update.sh"
  else
    echo "  2. Publish the first instance image:  bash scripts/root-node/release-watch.sh   (the newest signed release, its image checked with cosign)"
  fi
  echo "  3. Sign up the first account at ${PUBLIC_URL} with this setup code in the invite field:"
  echo "       $(grep '^ADMIN_SETUP_CODE=' "$ENV_FILE" | cut -d= -f2-)"
  echo "     It becomes the admin, the only one who can make invites; nobody can sign up without the code."
  if [ "$LAB" -eq 0 ]; then echo "  4. Once it works, let root follow published releases:  systemctl start koala-release-watch.timer"; fi
  echo
  echo "Sign-in with Google, GitHub or your organisation's own OpenID provider is optional (passwords work without it):"
  echo "  each is on once its variables are in ${ENV_FILE} and the backend restarts (systemctl restart nowrinkles)."
  echo "  Each provider's variables and redirect URI are listed under \"Configuring environment\" above; bootstrap.sh also takes"
  echo "  them from its own environment, as it takes the DNS providers' credentials."
}

main() {
  set -euo pipefail
  [ "$(id -u)" -eq 0 ] || die "Run as root — this installs packages and writes systemd units."
  wanted_settings
  SYSTEM="$(bash "${HERE}/almalinux.sh" /etc/os-release 2>&1)" || die "$SYSTEM"
  said_hello
  public_address

  step "Installing base packages"
  bash "${HERE}/packages.sh" || die "root's packages did not install; the step that failed says why above"

  the_platform
  release_signers
  signed_release
  built
  domains_here

  step "Hardening the host"
  LAB="$LAB" bash "$REPO_DIR/scripts/root-node/harden-host.sh" --fresh

  step "Configuring environment"
  ENV_FILE="$REPO_DIR/apps/backend/.env"
  COMPOSE_ENV="$REPO_DIR/.env"
  platform_keys
  compose_settings
  backend_settings
  headscale_settings

  step "Making the backend's account and folders"
  REPO_DIR="$REPO_DIR" bash scripts/root-node/units.sh

  services
  mail_setup
  on_own_mesh
  headscale_api_key
  registry
  cluster

  step "Completing root's settings"
  . "$REPO_DIR/scripts/root-node/root-settings.sh"
  ensure_root_settings "$ENV_FILE" "$REPO_DIR" "$COMPOSE_ENV" || die "root's settings could not be completed; see above"

  step "Measuring root: the cluster's monitoring, the exporters and the host collector"
  REPO_DIR="$REPO_DIR" COMPOSE_ENV="$COMPOSE_ENV" BACKEND_ENV="$ENV_FILE" bash scripts/root-node/root-telemetry.sh \
    || die "root cannot be measured yet; see above. Run bootstrap.sh again once it is fixed."

  step "Installing the systemd unit"
  REPO_DIR="$REPO_DIR" bash scripts/root-node/units.sh
  ok "nowrinkles.service and nowrinkles-workers.service enabled (start them once you have verified the build)"

  release_watch
  verified
  next_steps
}

if [[ "${BASH_SOURCE[0]}" == "$0" ]]; then main "$@"; fi
