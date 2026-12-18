# ── DUPLICATED, KNOWINGLY ── scripts/machine/machine.sh installs the same pinned Node.js on a person's machine; it is fetched and run on its own, so it cannot source this file. scripts/machine/machine.sh wins.
NODE_VERSION=22.23.4
NODE_SHA256_LINUX_X64=b8492284c76a54baf58d61668dd0e41ee0fc98adabf9503d30f05d08f55b4406
NODE_SHA256_LINUX_ARM64=f7a1e486dbc8b286847815b477d4fb5e9fb963ed4489c3e1588853d685f589f9

install_pinned_node() {
  case "$(uname -m)" in
    x86_64|amd64) node_platform=linux-x64; node_sha="$NODE_SHA256_LINUX_X64" ;;
    aarch64|arm64) node_platform=linux-arm64; node_sha="$NODE_SHA256_LINUX_ARM64" ;;
    *) echo "This computer is $(uname -m), which Koala's pinned Node.js does not come for"; return 1 ;;
  esac
  node_dir="/usr/local/lib/node-v${NODE_VERSION}"
  if [ ! -x "$node_dir/bin/node" ]; then
    node_work="$(mktemp -d)"
    fetched "https://nodejs.org/dist/v${NODE_VERSION}/node-v${NODE_VERSION}-${node_platform}.tar.gz" "$node_work/node.tar.gz" \
      || { rm -rf "$node_work"; echo "Node.js ${NODE_VERSION} could not be downloaded; nothing was installed"; return 1; }
    echo "${node_sha}  ${node_work}/node.tar.gz" | sha256sum -c --quiet - \
      || { rm -rf "$node_work"; echo "The Node.js download is not the one Koala pins (its sha256 differs); nothing was installed"; return 1; }
    tar -xzf "$node_work/node.tar.gz" -C "$node_work"
    mv "$node_work/node-v${NODE_VERSION}-${node_platform}" "$node_dir"
    rm -rf "$node_work"
  fi
  for tool in node npm npx; do ln -sfn "$node_dir/bin/$tool" "/usr/local/bin/$tool"; done
}
