#!/usr/bin/env bash
set -euo pipefail

REPO="$(git -C "$(dirname "$0")/.." rev-parse --show-toplevel)"
TOOLS="${REPO}/.ci-tools"
RUNNER_IMAGE=catthehacker/ubuntu:act-24.04
WORK=""
KEYS=""
TAG=""

cleanup() {
  [ -z "$WORK" ] || rm -rf "$WORK"
  [ -z "$KEYS" ] || rm -rf "$KEYS"
}
trap cleanup EXIT

usage() {
  cat <<EOF
npm run test:workflows                 actionlint every workflow, then run release.yml on a throwaway tag after HEAD,
                                       in a clone, signed by a throwaway key the throwaway release before it names
npm run test:workflows -- <tag>        the same on a tag npm run release made, before you push it
npm run test:workflows -- lint         actionlint only

act runs the jobs in Docker on this machine. It never publishes: under act the release
builds the image without pushing it, packages the chart and prints the notes it would post.
EOF
}

lint() {
  "$(bash "${REPO}/scripts/ci-tools.sh" actionlint)" "${REPO}"/.github/workflows/*.yml
  echo "actionlint: every workflow is valid"
}

clone() {
  mkdir -p "$TOOLS"
  WORK="$(mktemp -d "${TOOLS}/run.XXXXXX")"
  git clone -q --local "$REPO" "${WORK}/repo"
  git -C "${WORK}/repo" remote set-url origin "$(git -C "$REPO" remote get-url origin)"
}

throwaway_release() {
  local stamp clone="${WORK}/repo"
  stamp="$(date +%s)"
  KEYS="$(mktemp -d)"
  ssh-keygen -q -t ed25519 -N '' -C 'throwaway key for npm run test:workflows' -f "${KEYS}/key"
  local signing=(-c user.name=test-workflows -c user.email=test-workflows@localhost -c gpg.format=ssh -c "user.signingkey=${KEYS}/key")
  git -C "$clone" checkout -q --detach HEAD
  printf 'koala-release namespaces="git" %s\n' "$(cat "${KEYS}/key.pub")" > "${clone}/scripts/root-node/release-signers"
  git -C "$clone" "${signing[@]}" commit -qam "the throwaway release before, naming the throwaway key, for npm run test:workflows"
  git -C "$clone" "${signing[@]}" tag -s "v0000.00.00-act-${stamp}-before" -m "v0000.00.00-act-${stamp}-before" -m "Shipped and released from $(git -C "$clone" rev-parse --short=12 HEAD) after nothing: the release a throwaway tag comes after, only in this clone"
  git -C "$clone" "${signing[@]}" commit -q --allow-empty -m "the throwaway release's commit"
  TAG="v0000.00.00-act-${stamp}"
  git -C "$clone" "${signing[@]}" tag -s "$TAG" -m "$TAG" -m "Shipped and released from $(git -C "$clone" rev-parse --short=12 HEAD) after v0000.00.00-act-${stamp}-before: a throwaway tag for npm run test:workflows, signed by a throwaway key the release before it names, only in this clone"
}

act_in_clone() {
  local ref="$1" workflow="$2" event="$3"
  local act
  act="$(bash "${REPO}/scripts/ci-tools.sh" act)"
  git -C "${WORK}/repo" checkout -q "$ref"
  printf '%s\n' "$event" > "${WORK}/event.json"
  (cd "${WORK}/repo" && "$act" push \
    -W "$workflow" \
    -e "${WORK}/event.json" \
    -P "ubuntu-latest=${RUNNER_IMAGE}" \
    --container-architecture linux/amd64 \
    --pull=false)
}

ensure_runner_image() {
  docker image inspect "$RUNNER_IMAGE" >/dev/null 2>&1 && return 0
  echo "pulling ${RUNNER_IMAGE}, the image act runs ubuntu-latest jobs in (about 1.5 GB, once)"
  docker pull -q "$RUNNER_IMAGE" >/dev/null
}

release() {
  local tag="${1:-}"
  if [ -n "$tag" ]; then
    [ "$(git -C "$REPO" cat-file -t "refs/tags/${tag}" 2>/dev/null)" = tag ] || { echo "${tag} is not an annotated tag here" >&2; exit 1; }
    clone
  else
    clone
    throwaway_release
    tag="$TAG"
  fi
  ensure_runner_image
  act_in_clone "refs/tags/${tag}" .github/workflows/release.yml \
    "$(jq -n --arg ref "refs/tags/${tag}" '{ref: $ref}')"
  echo "release.yml ran on ${tag} under act"
}

case "${1:-}" in
  -h|--help) usage ;;
  lint) lint ;;
  *) lint; release "${1:-}" ;;
esac
