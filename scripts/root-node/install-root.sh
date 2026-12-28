#!/usr/bin/env bash
TRUSTED_SIGNERS="SHA256:KZVUsqr7MAHyZytVVIw9KgX8LJx2fVQHVvh/ctp6d+M SHA256:tRX6dJFQ0OlBZ7J3fjvu5POPZh6uCVDxb9P6LwntfAk"
REPO_DIR="${REPO_DIR:-/opt/nowrinkles}"
SIGNERS="${RELEASE_SIGNERS:-/etc/koala/release-signers}"

fingerprint() { printf '%s\n' "$1" | grep -oE '(ssh-ed25519|ssh-rsa|ecdsa-sha2-nistp[0-9]+|sk-ssh-ed25519@openssh\.com|sk-ecdsa-sha2-nistp256@openssh\.com) [A-Za-z0-9+/=]+' | ssh-keygen -lf - 2>/dev/null | awk '{print $2}' || true; }

trusted_signers() {
  local named line found
  if [ -s "$SIGNERS" ]; then
    echo "Root already trusts the release signers in ${SIGNERS}; they stay, and the ones this installer names (${TRUSTED_SIGNERS}) are not used."
    cp "$SIGNERS" "$KEPT"
    DESCRIBED="$SIGNERS"
    return 0
  fi
  named="$(git show "refs/tags/${RELEASE}:scripts/root-node/release-signers" 2>&1)" || { echo "Refusing ${RELEASE}: it names no release signers (${named})."; exit 1; }
  while IFS= read -r line; do
    case "$line" in ''|'#'*) continue ;; esac
    found="$(fingerprint "$line")"
    if [ -n "$found" ]; then
      case " ${TRUSTED_SIGNERS} " in *" ${found} "*) printf '%s\n' "$line" >> "$KEPT" ;; esac
    fi
  done <<< "$named"
  [ -s "$KEPT" ] || { echo "Refusing ${RELEASE}: none of the keys it names is one this installer trusts (${TRUSTED_SIGNERS}). Get install-root.sh from a release signed by a key you trust."; exit 1; }
  DESCRIBED="the keys this installer trusts (${TRUSTED_SIGNERS})"
}

signed_release() {
  local said
  said="$(git -c "gpg.ssh.allowedSignersFile=${KEPT}" verify-tag "refs/tags/${RELEASE}" 2>&1)" || { echo "Refusing ${RELEASE}: it is not signed by one of ${DESCRIBED}: $(printf '%s' "$said" | tail -1)"; exit 1; }
  if [ ! -s "$SIGNERS" ]; then
    install -d -m 755 "$(dirname "$SIGNERS")"
    install -m 644 "$KEPT" "$SIGNERS"
    echo "Root trusts releases signed by ${TRUSTED_SIGNERS}, from here on only through ${SIGNERS}."
  fi
}

asked_settings() {
  local provider_env value
  read -rp  "Root's domain (app.<it> and mesh.<it> are root's): " DOMAIN
  read -rp  "People's domain (their instances and apps live under it): " INGRESS_DOMAIN
  read -rp  "Your email, for Let's Encrypt certificate notices: " ACME_EMAIL
  for provider_env in CLOUDFLARE_API_TOKEN PORKBUN_API_KEY PORKBUN_API_SECRET_KEY; do
    read -rsp "${provider_env} (empty if neither domain uses it): " value; echo
    [ -z "$value" ] || export "${provider_env}=${value}"
  done
  read -rp  "Google client ID (empty to skip Google): " GOOGLE_CLIENT_ID
  if [ -n "$GOOGLE_CLIENT_ID" ]; then read -rsp "Google client secret: " GOOGLE_CLIENT_SECRET; echo; export GOOGLE_CLIENT_ID GOOGLE_CLIENT_SECRET; fi
}

main() {
  set -euo pipefail
  [ "$(id -u)" -eq 0 ] || { echo "Run this as root: sudo -i first"; exit 1; }
  command -v dnf >/dev/null || { echo "Root runs on AlmaLinux 10 only, and this system has no dnf: install AlmaLinux 10 on the server and run this again. Nothing was changed."; exit 1; }
  command -v git >/dev/null || dnf install -y -q git >/dev/null
  [ -d "${REPO_DIR}/.git" ] || git clone -q https://github.com/Luno89/provisioning.git "$REPO_DIR"
  cd "$REPO_DIR"
  git fetch -q origin --tags --prune
  RELEASE="${RELEASE:-$(git tag --list 'v*' --sort=-v:refname | head -1)}"
  [ -n "$RELEASE" ] || { echo "There is no release to install yet."; exit 1; }
  [ "$(git cat-file -t "refs/tags/${RELEASE}" 2>/dev/null)" = tag ] || { echo "Refusing ${RELEASE}: it is not an annotated release tag."; exit 1; }
  KEPT="$(mktemp)"
  trap 'rm -f "$KEPT"' EXIT
  trusted_signers
  signed_release
  git checkout -q --detach "$RELEASE"
  bash scripts/root-node/almalinux.sh /etc/os-release >/dev/null
  [ -n "${DOMAIN:-}" ] || asked_settings
  export DOMAIN INGRESS_DOMAIN ACME_EMAIL CERTIFICATES=acme
  bash scripts/root-node/bootstrap.sh 2>&1 | tee /root/koala-bootstrap.log
  systemctl start nowrinkles
  if [ -f scripts/root-node/root-ready.sh ]; then
    REPO_DIR="$REPO_DIR" bash scripts/root-node/root-ready.sh wait || { echo "Root did not say it is ready: journalctl -u nowrinkles -n 100 says why, and /api/ready/detail says what it waits on once you sign in."; exit 1; }
  else
    echo "${RELEASE} predates /api/ready, so nothing here waits on root saying it is ready; release-watch.sh does, once it moves root onto a release that says so."
  fi
  bash scripts/root-node/release-watch.sh "$RELEASE"
  echo "KOALA-ROOT-READY"
}

if [[ "${BASH_SOURCE[0]:-$0}" == "$0" ]]; then main "$@"; fi
