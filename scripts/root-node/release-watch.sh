#!/usr/bin/env bash

REPO_DIR="${REPO_DIR:-/opt/nowrinkles}"

github_slug() {
  printf '%s' "$1" | sed -nE 's#^(https://github\.com/|git@github\.com:)([^/]+/[^/]+)$#\2#p' | sed -E 's#\.git$##'
}

newer_than_published() {
  [ -n "$1" ] && [ "$(printf '%s\n%s\n' "$1" "$2" | sort -V | tail -1)" = "$1" ]
}

release_tag() {
  [[ "$1" =~ ^v[0-9]{4}\.[0-9]{2}\.[0-9]{2}(-[0-9]+)?$ ]]
}

newest_published() {
  local origin slug latest code
  origin="$(git -C "$REPO_DIR" remote get-url origin)"
  slug="$(github_slug "$origin")"
  [ -n "$slug" ] || { echo "root's checkout does not come from GitHub (${origin}), so there are no published releases to follow" >&2; exit 1; }
  latest="$(mktemp)"
  code="$(curl -sS -m 30 -o "$latest" -w '%{http_code}' "https://api.github.com/repos/${slug}/releases/latest" 2>/dev/null)" || code="${code:-000}"
  case "$code" in
    200) wanted="$(node -e 'let s="";process.stdin.on("data",(d)=>s+=d).on("end",()=>{try{console.log(JSON.parse(s).tag_name ?? "")}catch{console.log("")}})' < "$latest")" ;;
    404) rm -f "$latest"; echo "found no published release of ${slug} on GitHub; looking again next time"; exit 0 ;;
    *) echo "GitHub did not say which release of ${slug} is newest (${code}): $(head -c 300 "$latest")" >&2; rm -f "$latest"; exit 1 ;;
  esac
  rm -f "$latest"
  [ -n "$wanted" ] || { echo "GitHub's newest release of ${slug} names no tag" >&2; exit 1; }
  if [ "$wanted" = "$current" ]; then echo "root runs ${current}, the newest release"; exit 0; fi
  if newer_than_published "$current" "$wanted"; then
    echo "root runs ${current}, newer than the newest published release ${wanted}; leaving it"
    exit 0
  fi
  git -C "$REPO_DIR" rev-parse -q --verify "refs/tags/${wanted}" >/dev/null \
    || git -C "$REPO_DIR" fetch --quiet origin "refs/tags/${wanted}:refs/tags/${wanted}" \
    || { echo "could not fetch ${wanted} from origin to see what kind of release it is" >&2; exit 1; }
  if git -C "$REPO_DIR" for-each-ref --format='%(contents)' "refs/tags/${wanted}" | grep -q '^Hotfix released from '; then
    echo "${wanted} is a hotfix, released without the gates; root moves onto it only when the operator names it: bash ${REPO_DIR}/scripts/root-node/release-watch.sh ${wanted}"
    exit 0
  fi
}

main() {
  set -euo pipefail
  [ "$(id -u)" -eq 0 ] || { echo "Run as root: update.sh restarts a systemd unit." >&2; exit 1; }
  [ -d "$REPO_DIR/.git" ] || { echo "No repo at ${REPO_DIR}. Run bootstrap.sh first." >&2; exit 1; }
  current="$(git -C "$REPO_DIR" describe --exact-match --tags --match 'v*' HEAD 2>/dev/null || true)"
  wanted="${1:-}"
  [ -n "$wanted" ] || newest_published
  release_tag "$wanted" || { echo "${wanted} is not a release tag" >&2; exit 1; }
  echo "moving root from ${current:-$(git -C "$REPO_DIR" rev-parse --short=12 HEAD)} to ${wanted}"
  copy="$(mktemp -d)"
  trap 'rm -rf "$copy"' EXIT
cp "$REPO_DIR/scripts/root-node/update.sh" "$REPO_DIR/scripts/root-node/cdktf-bindings.sh" "$REPO_DIR/scripts/root-node/verify-release.sh" "$REPO_DIR/scripts/root-node/lab.sh" "$REPO_DIR/scripts/root-node/root-tls.sh" "$REPO_DIR/scripts/root-node/root-ready.sh" "$REPO_DIR/scripts/root-node/ready-verdict.ts" "$REPO_DIR/scripts/root-node/listening.sh" "$REPO_DIR/scripts/root-node/headscale-key.sh" "$copy/"
  bash "$copy/update.sh" "$wanted"
}

if [[ "${BASH_SOURCE[0]}" == "$0" ]]; then main "$@"; fi
