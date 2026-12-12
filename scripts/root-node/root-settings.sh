#!/usr/bin/env bash

ensure_root_setting() {
  local file="$1" name="$2" value="$3"
  grep -qE "^${name}=.+$" "$file" && return 0
  sed -i "/^${name}=$/d" "$file"
  echo "${name}=${value}" >> "$file"
  echo "  ✓ ${name} set"
}

ensure_root_settings() {
  local file="$1" repo="$2" compose="$3" public relay
  public="$(grep -E '^PUBLIC_URL=' "$file" | cut -d= -f2- || true)"
  [ -n "$public" ] || { echo "  ✗ PUBLIC_URL is not set in ${file}, so root's other addresses cannot be set from it" >&2; return 1; }
  ensure_root_setting "$file" PORT 3001
  ensure_root_setting "$file" APP_URL "$public"
  ensure_root_setting "$file" TEMPORAL_CONNECTION_ADDRESS 127.0.0.1:7233
  ensure_root_setting "$file" TEMPORAL_NAMESPACE default
  ensure_root_setting "$file" TEMPORAL_TLS_CA "${repo}/apps/backend/data/temporal-tls/ca.crt"
  ensure_root_setting "$file" DATA_DIR "${repo}/apps/backend/data"
  ensure_root_setting "$file" TERRAFORM_STATE local
  ensure_root_setting "$file" HEADSCALE_URL http://127.0.0.1:8080
  ensure_root_setting "$file" HEALTH_PORT 9466
  if grep -qx 'HEALTH_PORT=0' "$file"; then
    sed -i 's/^HEALTH_PORT=0$/HEALTH_PORT=9466/' "$file"
    echo "  ✓ HEALTH_PORT set to 9466, where root's host worker answers /healthz, so update.sh can wait on it"
  fi
  ensure_root_setting "$file" TEMPORAL_METRICS_PORT 9465
  ensure_root_setting "$file" METRICS_TOKEN "$(od -An -N32 -tx1 /dev/urandom | tr -d " \n")"
  ensure_root_setting "$file" INSTANCE_IMAGE_TAG "$(git -C "$repo" rev-parse --short=12 HEAD)"
  if ! grep -qE '^ROOT_APP_SIGNING_KEY=.+$' "$file"; then
    ensure_root_setting "$file" ROOT_APP_SIGNING_KEY "$(openssl genpkey -algorithm RSA -pkeyopt rsa_keygen_bits:3072 | base64 -w0)"
  fi
  relay="$(grep -E '^MAIL_RELAYHOST=' "$compose" 2>/dev/null | cut -d= -f2- || true)"
  [ -n "$relay" ] && ensure_root_setting "$file" MAIL_RELAYHOST "$relay"
  return 0
}
