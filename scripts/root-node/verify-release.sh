#!/usr/bin/env bash

SIGNERS="${RELEASE_SIGNERS:-/etc/koala/release-signers}"
COSIGN="${COSIGN:-cosign}"
PUBLISHED_IMAGE="${PUBLISHED_IMAGE:-ghcr.io/luno89/nowrinkles/app}"
RELEASE_REPO="${RELEASE_REPO:-Luno89/provisioning}"
ISSUER=https://token.actions.githubusercontent.com
NAMED=scripts/root-node/release-signers
PINNED_SIGNERS='koala-release namespaces="git" ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIObarGAxlMDfBDgERS4QqqG0x32NMulymqMcMekO6B6D koala release signing
koala-release-2 namespaces="git" ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIMfdqBjCeyAX06pfCtUDuu6VjGKxONcxPyf3YN2WWNPF koala-release-2'

usage() {
  cat <<EOF >&2
verify-release.sh tag <repo dir> <tag>       the tag is signed by a key in ${SIGNERS}; prints the commit it names
verify-release.sh adopt <repo dir> <tag>     the same, then ${SIGNERS} becomes the signers the tag's release names
verify-release.sh after <repo dir> <tag>     the tag is signed by a key this script pins or the release before it names,
                                             never only by one its own release-signers adds; prints the commit it names
verify-release.sh fingerprints <file>        the fingerprint of each key in an allowed signers file
verify-release.sh image <tag> <commit>       the image the Release workflow published for that commit was built by
                                             release.yml at that tag; pulls it and prints it by digest
EOF
  exit 2
}

fingerprints() {
  { grep -v '^[[:space:]]*#' "$1" || true; } \
    | { grep -oE '(ssh-ed25519|ssh-rsa|ecdsa-sha2-nistp[0-9]+|sk-ssh-ed25519@openssh\.com|sk-ecdsa-sha2-nistp256@openssh\.com) [A-Za-z0-9+/=]+' || true; } \
    | while read -r key; do printf '%s\n' "$key" | ssh-keygen -lf - | awk '{print $2}'; done
}

annotated() {
  [ "$(git -C "$1" cat-file -t "refs/tags/${2}" 2>/dev/null)" = tag ] || { echo "${2} is not an annotated tag" >&2; exit 1; }
}

signed_by() {
  local repo="$1" name="$2" file="$3" described="$4" said
  [ -s "$file" ] || { echo "no release signers at ${described}, so no tag can be trusted" >&2; exit 1; }
  annotated "$repo" "$name"
  said="$(git -C "$repo" -c gpg.ssh.allowedSignersFile="$file" verify-tag "$name" 2>&1)" \
    || { echo "${name} is not signed by a key in ${described}: $(printf '%s' "$said" | tail -1)" >&2; exit 1; }
  git -C "$repo" rev-parse "refs/tags/${name}^{commit}"
}

tag() {
  signed_by "$1" "$2" "$SIGNERS" "$SIGNERS"
}

adopt() {
  local repo="$1" name="$2" commit next
  commit="$(tag "$repo" "$name")"
  next="$(mktemp "${SIGNERS}.XXXXXX")"
  git -C "$repo" show "${commit}:${NAMED}" > "$next" 2>/dev/null \
    || { rm -f "$next"; echo "${name} names no release signers in ${NAMED}, so root keeps trusting $(fingerprints "$SIGNERS" | paste -sd, -) and does not move onto it" >&2; exit 1; }
  [ -n "$(fingerprints "$next")" ] \
    || { rm -f "$next"; echo "${name}'s ${NAMED} holds no key, so root keeps trusting $(fingerprints "$SIGNERS" | paste -sd, -) and does not move onto it" >&2; exit 1; }
  if cmp -s "$next" "$SIGNERS"; then
    rm -f "$next"
  else
    chmod 644 "$next"
    mv "$next" "$SIGNERS"
    echo "${name}, signed by a key root trusted, names who signs releases from now on: root trusts $(fingerprints "$SIGNERS" | paste -sd, -)" >&2
  fi
  echo "$commit"
}

after() {
  local repo="$1" name="$2" previous file
  annotated "$repo" "$name"
  previous="$(git -C "$repo" describe --tags --abbrev=0 --match 'v*' --exclude "$name" "refs/tags/${name}^{commit}" 2>&1)" \
    || { echo "no release comes before ${name}, so nothing it did not write itself names who may sign it: ${previous}" >&2; exit 1; }
  file="$(mktemp)"
  git -C "$repo" show "refs/tags/${previous}:${NAMED}" > "$file" 2>/dev/null \
    || { rm -f "$file"; echo "${previous}, the release before ${name}, names no release signers in ${NAMED}" >&2; exit 1; }
  printf '%s\n' "$PINNED_SIGNERS" >> "$file"
  ( signed_by "$repo" "$name" "$file" "${previous}'s ${NAMED} or pinned in verify-release.sh" ) || { rm -f "$file"; exit 1; }
  rm -f "$file"
}

image() {
  local name="$1" commit="$2" pulled digest said
  [[ "$commit" =~ ^[0-9a-f]{40}$ ]] || { echo "give the tag's whole commit, not ${commit}" >&2; exit 1; }
  pulled="${PUBLISHED_IMAGE}:${commit:0:12}"
  docker pull -q "$pulled" >/dev/null || { echo "${pulled} is not published" >&2; exit 1; }
  digest="$(docker image inspect --format '{{range .RepoDigests}}{{println .}}{{end}}' "$pulled" | grep -m1 "^${PUBLISHED_IMAGE}@sha256:" || true)"
  [ -n "$digest" ] || { echo "${pulled} has no digest from ${PUBLISHED_IMAGE}" >&2; exit 1; }
  said="$("$COSIGN" verify-attestation --type slsaprovenance1 \
    --certificate-oidc-issuer "$ISSUER" \
    --certificate-identity "https://github.com/${RELEASE_REPO}/.github/workflows/release.yml@refs/tags/${name}" \
    --certificate-github-workflow-sha "$commit" \
    "$digest" 2>&1)" \
    || { echo "${digest} carries no attestation that release.yml built it from ${commit:0:12} at ${name}: $(printf '%s' "$said" | tail -1)" >&2; exit 1; }
  echo "$digest"
}

main() {
  set -euo pipefail
  case "${1:-}" in
    tag) [ $# -eq 3 ] || usage; tag "$2" "$3" ;;
    adopt) [ $# -eq 3 ] || usage; adopt "$2" "$3" ;;
    after) [ $# -eq 3 ] || usage; after "$2" "$3" ;;
    fingerprints) [ $# -eq 2 ] || usage; fingerprints "$2" ;;
    image) [ $# -eq 3 ] || usage; image "$2" "$3" ;;
    *) usage ;;
  esac
}

if [[ "${BASH_SOURCE[0]}" == "$0" ]]; then main "$@"; fi
