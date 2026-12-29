DEV_IMAGE_ACCEPT='Accept: application/vnd.oci.image.index.v1+json, application/vnd.oci.image.manifest.v1+json, application/vnd.docker.distribution.manifest.list.v2+json, application/vnd.docker.distribution.manifest.v2+json'
DEV_IMAGE_LABEL='koala.dev.image-inputs'
DEV_IMAGE_CONTEXT='Dockerfile .dockerignore apps packages scripts charts k8s docker vendor package.json package-lock.json dependencies.pins.json tsconfig.json'
DEV_IMAGE_PRUNES='-path */node_modules -prune -o -path */.git -prune -o -path apps/backend/data -prune -o -path apps/frontend/dist -prune -o -name .env -prune -o -name .env.* -prune -o -name *.log -prune -o -name *.tfstate -prune -o -name *.tfstate.* -prune -o -path */terraform.tfstate.d -prune -o -path */.terraform -prune -o -path */cdktf.out -prune -o -path */test-results -prune -o -type f'

dev_image_inputs() {
  local root="$1" file
  if git -C "$root" rev-parse HEAD >/dev/null 2>&1; then
    {
      git -C "$root" ls-tree -r HEAD -- $DEV_IMAGE_CONTEXT
      git -C "$root" diff HEAD --binary -- $DEV_IMAGE_CONTEXT
      git -C "$root" ls-files --others --exclude-standard -- $DEV_IMAGE_CONTEXT | LC_ALL=C sort |
        { grep -v -E '(^|/)node_modules/|(^|/)\.git/|^apps/backend/data/|^apps/frontend/dist/|(^|/)\.env(\.|$)|\.log$|\.tfstate(\.|$)|(^|/)terraform\.tfstate\.d/|(^|/)\.terraform/|(^|/)cdktf\.out/|(^|/)test-results/' || true; } |
        while IFS= read -r file; do
          [ -f "$root/$file" ] || continue
          printf 'untracked %s\n' "$file"
          sha256sum "$root/$file"
        done
    } | sha256sum | cut -d' ' -f1
  else
    ( cd "$root" && set -f && find $DEV_IMAGE_CONTEXT $DEV_IMAGE_PRUNES -print 2>/dev/null | LC_ALL=C sort | xargs -r -d '\n' sha256sum ) | sha256sum | cut -d' ' -f1
  fi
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

dev_image_newest_input_mtime() {
  local root="$1"
  ( cd "${root}" && set -f && find $DEV_IMAGE_CONTEXT $DEV_IMAGE_PRUNES -printf '%T@\n' 2>/dev/null | sort -n | tail -1 )
}

dev_image_newer_than_inputs() {
  local root="$1" registry="$2" created newest
  created="$(dev_image_config "${registry}" | node -e 'const c = JSON.parse(require("fs").readFileSync(0,"utf8")); console.log(c.created ?? "")' 2>/dev/null || true)"
  [ -n "${created}" ] || return 1
  newest="$(dev_image_newest_input_mtime "${root}")"
  [ -n "${newest}" ] || return 0
  node -e 'process.exit(Date.parse(process.argv[1]) >= Number(process.argv[2]) * 1000 ? 0 : 1)' "${created}" "${newest}"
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
