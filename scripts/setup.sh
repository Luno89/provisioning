#!/bin/bash
SETUP_LIB="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)/lib"
. "$SETUP_LIB/system-setup.sh"
. "$SETUP_LIB/docker.sh"
. "$SETUP_LIB/dev-tools.sh"
. "$SETUP_LIB/../root-node/cdktf-bindings.sh"

setup_ran() {
    local root="$1" detected_os
    shift
    if [ "$(id -u)" -eq 0 ]; then
        echo "Run npm run setup as yourself, not with sudo: it asks sudo itself, only for the commands that need root."
        exit 1
    fi

    cd "$root"
    detected_os="$(uname -s)"

    if [ "$detected_os" = "Linux" ] && [ -z "${KOALA_IN_DOCKER_GROUP:-}" ]; then
        system_set_up
    fi

    if [ "$detected_os" = "Darwin" ] && ! docker info >/dev/null 2>&1; then
        command -v brew >/dev/null 2>&1 || { echo "Install Homebrew (https://brew.sh) or Docker Desktop, then run npm run setup again."; exit 1; }
        command -v colima >/dev/null 2>&1 || brew install colima docker
        colima status >/dev/null 2>&1 || colima start
    fi
    docker_as_person "$(pwd)/scripts/setup.sh" "$@"
    echo "Docker runs"

    bash scripts/setup-binaries.sh
    export PATH=$(pwd)/bin:$PATH

    echo "Installing the workspaces' packages"
    npm ci

    echo "Fetching the Chromium the browser tests run, the one this Playwright pins"
    npx playwright install chromium

    echo "Generating CDKTF's provider bindings"
    (contacts_nobody && cd packages/cdktf-infra && npx cdktf get)

    git config core.hooksPath .githooks

    mkdir -p apps/backend/data
    [ -f apps/backend/.env ] || cp apps/backend/.env.example apps/backend/.env
    echo "Writing the platform keys apps/backend/.env lacks"
    npm run -s keys -w apps/backend -- --write-env

    echo "Giving Claude Code the TypeScript language server its LSP tool runs here"
    dev_tools_set_up

    echo ""
    echo "Setup is done. npm run dev starts root, signs you up, joins this computer as your machine and puts Koala on it."
}

if [ "${BASH_SOURCE[0]}" = "$0" ]; then
    set -euo pipefail
    setup_ran "$(cd "$(dirname "$0")/.." && pwd)" "$@"
fi
