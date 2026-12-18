# ── DUPLICATED, KNOWINGLY ── scripts/machine/machine.sh installs the same pinned Node.js on a person's machine; it is fetched and run on its own, so it cannot source this file. scripts/machine/machine.sh wins.
NODE_VERSION=22.23.4
NODE_SHA256_LINUX_X64=b8492284c76a54baf58d61668dd0e41ee0fc98adabf9503d30f05d08f55b4406
NODE_SHA256_LINUX_ARM64=f7a1e486dbc8b286847815b477d4fb5e9fb963ed4489c3e1588853d685f589f9

pinned_node_platform() {
  case "$(uname -m)" in
    x86_64|amd64) NODE_PLATFORM=linux-x64; NODE_SHA256="$NODE_SHA256_LINUX_X64" ;;
    aarch64|arm64) NODE_PLATFORM=linux-arm64; NODE_SHA256="$NODE_SHA256_LINUX_ARM64" ;;
    *) echo "This computer is $(uname -m), which Koala's pinned Node.js does not come for"; return 1 ;;
  esac
  NODE_URL="https://nodejs.org/dist/v${NODE_VERSION}/node-v${NODE_VERSION}-${NODE_PLATFORM}.tar.gz"
}
