set -euo pipefail
[ "$(id -u)" -eq 0 ] || { echo "Run this as root: sudo -i first"; exit 1; }
command -v dnf >/dev/null || { echo "Root runs on AlmaLinux 10 only, and this system has no dnf: install AlmaLinux 10 on the server and run this again. Nothing was changed."; exit 1; }
command -v git >/dev/null || dnf install -y -q git >/dev/null
[ -d /opt/nowrinkles/.git ] || git clone -q https://github.com/Luno89/provisioning.git /opt/nowrinkles
cd /opt/nowrinkles
git fetch -q --tags --prune
RELEASE="$(git tag --list 'v*' --sort=-v:refname | head -1)"
[ -n "$RELEASE" ] || { echo "There is no release to install yet."; exit 1; }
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
if [ -f scripts/root-node/root-ready.sh ]; then
  REPO_DIR=/opt/nowrinkles bash scripts/root-node/root-ready.sh wait || { echo "Root did not say it is ready: journalctl -u nowrinkles -n 100 says why, and /api/ready/detail says what it waits on once you sign in."; exit 1; }
else
  echo "${RELEASE} predates /api/ready, so nothing here waits on root saying it is ready; release-watch.sh does, once it moves root onto a release that says so."
fi
bash scripts/root-node/release-watch.sh
echo "KOALA-ROOT-READY"
