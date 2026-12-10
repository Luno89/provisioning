#!/usr/bin/env bash
set -euo pipefail
[ "$(id -u)" -eq 0 ] || { echo "Run this as root: sudo -i first"; exit 1; }
command -v dnf >/dev/null || { echo "Root runs on AlmaLinux 10 only, and this system has no dnf: install AlmaLinux 10 on the server and run this again. Nothing was changed."; exit 1; }
command -v git >/dev/null || dnf install -y -q git >/dev/null
[ -d /opt/nowrinkles/.git ] || git clone -q https://github.com/Luno89/provisioning.git /opt/nowrinkles
cd /opt/nowrinkles
git fetch -q origin main --tags --prune
RELEASE="$(git tag --list 'v*' --sort=-v:refname | head -1)"
[ -n "$RELEASE" ] || { echo "There is no release to install yet."; exit 1; }
SIGNERS="$(mktemp)"
trap 'rm -f "$SIGNERS"' EXIT
git show origin/main:scripts/root-node/release-signers > "$SIGNERS"
git -c "gpg.ssh.allowedSignersFile=${SIGNERS}" verify-tag "refs/tags/${RELEASE}" >/dev/null 2>&1 || { echo "Refusing ${RELEASE}: not signed by a key in origin/main:scripts/root-node/release-signers."; exit 1; }
git checkout -q --detach "$RELEASE"
bash scripts/root-node/almalinux.sh /etc/os-release >/dev/null
read -rp  "Root's domain (app.<it> and mesh.<it> are root's): " DOMAIN
read -rp  "People's domain (their instances and apps live under it): " INGRESS_DOMAIN
read -rp  "Your email, for Let's Encrypt certificate notices: " ACME_EMAIL
for provider_env in CLOUDFLARE_API_TOKEN PORKBUN_API_KEY PORKBUN_API_SECRET_KEY; do
  read -rsp "${provider_env} (empty if neither domain uses it): " value; echo
  [ -z "$value" ] || export "${provider_env}=${value}"
done
read -rp  "Google client ID (empty to skip Google): " GOOGLE_CLIENT_ID
if [ -n "$GOOGLE_CLIENT_ID" ]; then read -rsp "Google client secret: " GOOGLE_CLIENT_SECRET; echo; export GOOGLE_CLIENT_ID GOOGLE_CLIENT_SECRET; fi
export DOMAIN INGRESS_DOMAIN ACME_EMAIL CERTIFICATES=acme
bash scripts/root-node/bootstrap.sh 2>&1 | tee /root/koala-bootstrap.log
systemctl start nowrinkles
bash scripts/root-node/release-watch.sh "$RELEASE"
echo "KOALA-ROOT-READY"
