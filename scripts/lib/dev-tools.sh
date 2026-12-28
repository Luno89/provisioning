. "$(dirname "${BASH_SOURCE[0]}")/fetched.sh"

TS_LANGUAGE_SERVER_VERSION=6.1.0
TS_LANGUAGE_SERVER_SHA256=7e32f3958f4ce9f6e5d7169dd091602456896d2768a62a32b5abc62ea51767b0
TS_LANGUAGE_SERVER_PREFIX="$HOME/.local"
TYPESCRIPT_LSP_PLUGIN=typescript-lsp@claude-plugins-official

dev_tool_refused() {
  echo "$*" >&2
  exit 1
}

sha256_of() {
  if type -P sha256sum >/dev/null; then sha256sum "$1"; else shasum -a 256 "$1"; fi | cut -d' ' -f1
}

language_server_found() {
  local found
  found="$(type -P typescript-language-server)" || return 1
  [ "$("$found" --version)" = "$TS_LANGUAGE_SERVER_VERSION" ]
}

language_server_installed() {
  local what="typescript-language-server ${TS_LANGUAGE_SERVER_VERSION}" stage tarball url
  url="https://registry.npmjs.org/typescript-language-server/-/typescript-language-server-${TS_LANGUAGE_SERVER_VERSION}.tgz"
  stage="$(mktemp -d)"
  tarball="${stage}/typescript-language-server-${TS_LANGUAGE_SERVER_VERSION}.tgz"
  if ! fetched "$url" "$tarball"; then
    rm -rf "$stage"
    dev_tool_refused "${what} could not be fetched from ${url}, so it was not installed"
  fi
  if [ "$(sha256_of "$tarball")" != "$TS_LANGUAGE_SERVER_SHA256" ]; then
    rm -rf "$stage"
    dev_tool_refused "${what} at ${url} is not the one Koala pins (its sha256 differs), so it was not installed"
  fi
  if ! npm install --global --prefix "$TS_LANGUAGE_SERVER_PREFIX" --ignore-scripts --no-audit --no-fund "$tarball"; then
    rm -rf "$stage"
    dev_tool_refused "npm could not install ${what} into ${TS_LANGUAGE_SERVER_PREFIX}; fix what it said, then run npm run setup again"
  fi
  rm -rf "$stage"
}

language_server_wanted() {
  local what="typescript-language-server ${TS_LANGUAGE_SERVER_VERSION}" found
  if language_server_found; then
    echo "${what} is here already"
    return 0
  fi
  echo "Installing ${what} into ${TS_LANGUAGE_SERVER_PREFIX}, as you: Claude Code's TypeScript plugin runs it, and it reads this repository's own TypeScript"
  language_server_installed
  language_server_found && return 0
  if found="$(type -P typescript-language-server)"; then
    dev_tool_refused "${what} is installed in ${TS_LANGUAGE_SERVER_PREFIX}/bin, but your PATH finds ${found} first, version $("$found" --version), which is yours and left as it is. Put ${TS_LANGUAGE_SERVER_PREFIX}/bin before it on your PATH, or remove it, then run npm run setup again."
  fi
  dev_tool_refused "${what} is installed in ${TS_LANGUAGE_SERVER_PREFIX}/bin, but your PATH finds no typescript-language-server, so Claude Code would not either. Put ${TS_LANGUAGE_SERVER_PREFIX}/bin on your PATH (on Debian and Ubuntu, logging in again does it now that the folder is there), then run npm run setup again."
}

typescript_lsp_plugin_state() {
  local listed
  listed="$(claude plugin list --json)" || dev_tool_refused "claude plugin list --json failed, so setup cannot tell whether Claude Code has ${TYPESCRIPT_LSP_PLUGIN}; fix what it said, then run npm run setup again"
  printf '%s' "$listed" | node -e '
    let text = "";
    process.stdin.on("data", (chunk) => { text += chunk; });
    process.stdin.on("end", () => {
      const plugin = JSON.parse(text).find((each) => each.id === process.argv[1]);
      console.log(plugin === undefined ? "missing" : plugin.enabled ? "on" : "off");
    });
  ' "$TYPESCRIPT_LSP_PLUGIN"
}

typescript_lsp_plugin_wanted() {
  local state
  if ! type -P claude >/dev/null; then
    echo "Skipped Claude Code's ${TYPESCRIPT_LSP_PLUGIN} plugin: Claude Code (claude) is not on your PATH. Once it is installed, claude plugin install ${TYPESCRIPT_LSP_PLUGIN} --scope user adds it."
    return 0
  fi
  state="$(typescript_lsp_plugin_state)" || exit 1
  case "$state" in
    on) echo "Claude Code's ${TYPESCRIPT_LSP_PLUGIN} plugin is installed already" ;;
    off) echo "Claude Code's ${TYPESCRIPT_LSP_PLUGIN} plugin is installed, but you turned it off, so it is left off and Claude Code has no LSP tool here; claude plugin enable ${TYPESCRIPT_LSP_PLUGIN} turns it on" ;;
    missing)
      echo "Installing Claude Code's ${TYPESCRIPT_LSP_PLUGIN} plugin, for you alone; Claude Code uses it from its next start"
      claude plugin install "$TYPESCRIPT_LSP_PLUGIN" --scope user \
        || dev_tool_refused "claude plugin install ${TYPESCRIPT_LSP_PLUGIN} failed; fix what it said, then run npm run setup again" ;;
  esac
}

dev_tools_set_up() {
  if type -P claude >/dev/null; then
    language_server_wanted
  else
    echo "Skipped the TypeScript language server, which only Claude Code runs: Claude Code (claude) is not on your PATH. Once it is installed, npm run setup adds it."
  fi
  typescript_lsp_plugin_wanted
}
