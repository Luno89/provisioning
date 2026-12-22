DEV_IMAGE_ACCEPT='Accept: application/vnd.oci.image.index.v1+json, application/vnd.oci.image.manifest.v1+json, application/vnd.docker.distribution.manifest.list.v2+json, application/vnd.docker.distribution.manifest.v2+json'
DEV_IMAGE_LABEL='koala.dev.image-inputs'

dev_image_inputs() {
  local root="$1"
  cat "${root}/Dockerfile" "${root}/package-lock.json" "${root}/docker/entrypoint.sh" | sha256sum | cut -d' ' -f1
}

dev_image_present() {
  local registry="$1"
  curl -fsS -o /dev/null "${registry}/v2/nowrinkles/app/manifests/dev" -H "${DEV_IMAGE_ACCEPT}"
}

dev_image_config() {
  local registry="$1" manifest config_digest sub_digest
  manifest="$(curl -fsS "${registry}/v2/nowrinkles/app/manifests/dev" -H "${DEV_IMAGE_ACCEPT}" 2>/dev/null)" || return 1
  config_digest="$(printf '%s' "${manifest}" | node -e 'const m = JSON.parse(require("fs").readFileSync(0,"utf8")); console.log(m.config?.digest ?? "")' 2>/dev/null || true)"
  if [ -z "${config_digest}" ]; then
    sub_digest="$(printf '%s' "${manifest}" | node -e 'const m = JSON.parse(require("fs").readFileSync(0,"utf8")); const pick = (m.manifests ?? []).find((x) => x.platform?.os === "linux") ?? m.manifests?.[0]; console.log(pick?.digest ?? "")' 2>/dev/null || true)"
    [ -n "${sub_digest}" ] || return 1
    manifest="$(curl -fsS "${registry}/v2/nowrinkles/app/manifests/${sub_digest}" -H "${DEV_IMAGE_ACCEPT}" 2>/dev/null)" || return 1
    config_digest="$(printf '%s' "${manifest}" | node -e 'const m = JSON.parse(require("fs").readFileSync(0,"utf8")); console.log(m.config?.digest ?? "")' 2>/dev/null || true)"
  fi
  [ -n "${config_digest}" ] || return 1
  curl -fsS "${registry}/v2/nowrinkles/app/blobs/${config_digest}" 2>/dev/null
}

dev_image_label() {
  local registry="$1"
  dev_image_config "${registry}" \
    | node -e 'const c = JSON.parse(require("fs").readFileSync(0,"utf8")); console.log(c.config?.Labels?.["'"${DEV_IMAGE_LABEL}"'"] ?? "")' 2>/dev/null || true
}

dev_image_newer_than_inputs() {
  local root="$1" registry="$2" created
  created="$(dev_image_config "${registry}" | node -e 'const c = JSON.parse(require("fs").readFileSync(0,"utf8")); console.log(c.created ?? "")' 2>/dev/null || true)"
  [ -n "${created}" ] || return 1
  node -e '
    const fs = require("fs");
    const created = Date.parse(process.argv[1]);
    if (Number.isNaN(created)) process.exit(1);
    const newest = Math.max(...process.argv.slice(2).map((f) => fs.statSync(f).mtimeMs));
    process.exit(created >= newest ? 0 : 1);
  ' "${created}" "${root}/Dockerfile" "${root}/package-lock.json" "${root}/docker/entrypoint.sh"
}

ensure_dev_image() {
  local root="$1" dev_data="$2" image="$3" registry="$4"
  local inputs present=0 stamp label
  inputs="$(dev_image_inputs "${root}")"
  if dev_image_present "${registry}"; then
    present=1
    label="$(dev_image_label "${registry}")"
    stamp="$(cat "${dev_data}/image.sha" 2>/dev/null || true)"
    if [ "${label}" = "${inputs}" ] || [ "${stamp}" = "${inputs}" ]; then
      return 0
    fi
    if [ -z "${label}" ] && dev_image_newer_than_inputs "${root}" "${registry}"; then
      printf '%s\n' "${inputs}" > "${dev_data}/image.sha"
      return 0
    fi
  fi
  say "Building the image Koala's pods start from (its tools; they run this checkout)"
  if quietly docker build --label "${DEV_IMAGE_LABEL}=${inputs}" -t "${image}" "${root}" && quietly docker push "${image}"; then
    echo "  built and pushed to root's registry"
    printf '%s\n' "${inputs}" > "${dev_data}/image.sha"
    return 0
  fi
  if [ "${present}" -eq 1 ]; then
    echo "  could not rebuild ${image}; keeping the ${image} already in root's registry (dev pods mount this checkout)"
    return 0
  fi
  return 1
}
