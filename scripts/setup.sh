#!/bin/bash
set -euo pipefail

if [ "$(id -u)" -eq 0 ]; then
    echo "Run npm run setup as yourself, not with sudo: it asks sudo itself, only for the commands that need root."
    exit 1
fi

cd "$(dirname "$0")/.."
DETECTED_OS="$(uname -s)"

if [ "$DETECTED_OS" = "Linux" ] && [ -z "${KOALA_IN_DOCKER_GROUP:-}" ]; then
    . scripts/lib/system-setup.sh
    system_set_up
fi

if [ "$DETECTED_OS" = "Darwin" ] && ! docker info >/dev/null 2>&1; then
    command -v brew >/dev/null 2>&1 || { echo "Install Homebrew (https://brew.sh) or Docker Desktop, then run npm run setup again."; exit 1; }
    command -v colima >/dev/null 2>&1 || brew install colima docker
    colima status >/dev/null 2>&1 || colima start
fi
. scripts/lib/docker.sh
docker_as_person "$(pwd)/scripts/setup.sh" "$@"
echo "Docker runs"

bash scripts/setup-binaries.sh
export PATH=$(pwd)/bin:$PATH

echo "Installing the workspaces' packages"
npm ci

echo "Fetching the Mongo the tests run, the version production pins"
MONGOMS_DOWNLOAD_DIR="$HOME/.cache/mongodb-binaries" MONGOMS_VERSION=8.0.38 node node_modules/mongodb-memory-server/postinstall.js

echo "Fetching the Chromium the browser tests run, the one this Playwright pins"
npx playwright install chromium

echo "Generating CDKTF's provider bindings"
(cd packages/cdktf-infra && npx cdktf get)

git config core.hooksPath .githooks

mkdir -p apps/backend/data
[ -f apps/backend/.env ] || cp apps/backend/.env.example apps/backend/.env
echo "Writing the platform keys apps/backend/.env lacks"
npm run -s keys -w apps/backend -- --write-env

echo ""
echo "Setup is done. npm run dev starts root, signs you up, joins this computer as your machine and puts Koala on it."
