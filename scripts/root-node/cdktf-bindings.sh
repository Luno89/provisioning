#!/usr/bin/env bash

contacts_nobody() {
  export CHECKPOINT_DISABLE=1 DISABLE_VERSION_CHECK=true npm_config_update_notifier=false
}

providers_of() {
  node -e 'for (const p of require(process.argv[1]).terraformProviders) console.log(p)' "$1/cdktf.json"
}

binding_of() {
  local name="${1%@*}"
  echo "${name##*/}"
}

missing_bindings() {
  local infra="$1" provider
  missing=()
  while IFS= read -r provider; do
    [ -d "$infra/.gen/providers/$(binding_of "$provider")" ] || missing+=("$provider")
  done < <(providers_of "$infra")
}

generate_bindings() {
  local infra="$1" provider
  echo "the checkout has no CDKTF bindings for ${missing[*]}; generating them"
  work="$(mktemp -d)"
  trap 'rm -rf "$work"' EXIT
  node -e 'console.log(JSON.stringify({ language: "typescript", app: "true", projectId: "cdktf-infra", sendCrashReports: "false", terraformProviders: process.argv.slice(1) }))' "${missing[@]}" > "$work/cdktf.json"
  (contacts_nobody && cd "$work" && TERRAFORM_BINARY_NAME="$TERRAFORM" "$CDKTF" get --output .gen >/dev/null)
  for provider in "${missing[@]}"; do
    [ -d "$work/.gen/providers/$(binding_of "$provider")" ] || { echo "cdktf get wrote no bindings for ${provider}" >&2; return 1; }
  done
  mkdir -p "$infra/.gen/providers"
  cp -r "$work/.gen/providers/." "$infra/.gen/providers/"
  echo "CDKTF bindings generated for ${missing[*]}"
}

main() {
  set -euo pipefail
  local repo="${1:?usage: cdktf-bindings.sh <checkout>}"
  local infra="$repo/packages/cdktf-infra"
  TERRAFORM="${TERRAFORM:-$repo/bin/terraform}"
  CDKTF="${CDKTF:-$repo/node_modules/.bin/cdktf}"
  [ -x "$CDKTF" ] || { echo "no cdktf at ${CDKTF}; run npm ci in ${repo} first" >&2; exit 1; }
  missing_bindings "$infra"
  [ "${#missing[@]}" -eq 0 ] && exit 0
  generate_bindings "$infra"
}

if [[ "${BASH_SOURCE[0]}" == "$0" ]]; then main "$@"; fi
