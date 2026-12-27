setup() {
  load ../testing/unit
  REAL_NODE="$(type -P node)"
  under_test "$BATS_TEST_DIRNAME/../lib/dev-tools.sh"
  unset -f node
  CALLS="$BATS_TEST_TMPDIR/calls"
  TOOLS="$BATS_TEST_TMPDIR/tools"
  PLUGINS="$BATS_TEST_TMPDIR/plugins.json"
  TS_LANGUAGE_SERVER_PREFIX="$BATS_TEST_TMPDIR/home/.local"
  mkdir -p "$TOOLS"
  ln -s "$REAL_NODE" "$TOOLS/node"
  PATH="$TS_LANGUAGE_SERVER_PREFIX/bin:$TOOLS:/usr/bin:/bin"
  echo '[]' > "$PLUGINS"
  printf '#!/bin/bash\necho "claude $*" >> "%s"\n[ "$*" = "plugin list --json" ] && cat "%s"\nexit 0\n' "$CALLS" "$PLUGINS" > "$TOOLS/claude"
  chmod +x "$TOOLS/claude"
  echo 'the pinned tarball' > "$BATS_TEST_TMPDIR/served.tgz"
  TS_LANGUAGE_SERVER_SHA256="$(sha256sum "$BATS_TEST_TMPDIR/served.tgz" | cut -d' ' -f1)"
  fetched() { echo "fetched $1" >> "$CALLS"; cp "$BATS_TEST_TMPDIR/served.tgz" "$2"; }
  npm() {
    echo "npm $*" >> "$CALLS"
    server_at "$TS_LANGUAGE_SERVER_PREFIX/bin" "$TS_LANGUAGE_SERVER_VERSION"
  }
}

server_at() {
  mkdir -p "$1"
  printf '#!/bin/bash\n[ "$1" = --version ] && echo %s\n' "$2" > "$1/typescript-language-server"
  chmod +x "$1/typescript-language-server"
}

calls() { cat "$CALLS" 2>/dev/null || true; }

@test "the pinned language server on the person's PATH is left as it is, nothing fetched or installed" {
  server_at "$TOOLS" "$TS_LANGUAGE_SERVER_VERSION"
  run language_server_wanted
  assert_success
  assert_output --partial "typescript-language-server ${TS_LANGUAGE_SERVER_VERSION} is here already"
  assert_equal "$(calls)" ""
}

@test "a missing language server is fetched at its pinned version, checked, and installed as the person into their own prefix" {
  run language_server_wanted
  assert_success
  assert_output --partial "Installing typescript-language-server ${TS_LANGUAGE_SERVER_VERSION} into ${TS_LANGUAGE_SERVER_PREFIX}, as you"
  assert_output --partial "this repository's own TypeScript"
  run calls
  assert_line --index 0 "fetched https://registry.npmjs.org/typescript-language-server/-/typescript-language-server-${TS_LANGUAGE_SERVER_VERSION}.tgz"
  assert_line --index 1 --regexp "^npm install --global --prefix ${TS_LANGUAGE_SERVER_PREFIX} --ignore-scripts --no-audit --no-fund /.*/typescript-language-server-${TS_LANGUAGE_SERVER_VERSION}\.tgz$"
  assert_equal "$(calls | wc -l)" 2
}

@test "another version of the language server of ours is replaced by the pinned one" {
  server_at "$TS_LANGUAGE_SERVER_PREFIX/bin" 0.0.1
  run language_server_wanted
  assert_success
  run calls
  assert_line --index 1 --regexp "^npm install --global --prefix "
  assert_equal "$("$TS_LANGUAGE_SERVER_PREFIX/bin/typescript-language-server" --version)" "$TS_LANGUAGE_SERVER_VERSION"
}

@test "a tarball that is not the one Koala pins is never installed, and setup says so" {
  echo 'something else' > "$BATS_TEST_TMPDIR/served.tgz"
  run language_server_wanted
  assert_failure
  assert_output --partial "is not the one Koala pins (its sha256 differs), so it was not installed"
  run calls
  refute_line --partial 'npm '
  [ ! -e "$TS_LANGUAGE_SERVER_PREFIX/bin/typescript-language-server" ]
}

@test "a tarball that could not be fetched installs nothing and says where it came from" {
  fetched() { echo "fetched $1" >> "$CALLS"; return 1; }
  run language_server_wanted
  assert_failure
  assert_output --partial "could not be fetched from https://registry.npmjs.org/typescript-language-server/"
  run calls
  refute_line --partial 'npm '
}

@test "a language server installed where the person's PATH does not find it is an error that says what to put on PATH" {
  PATH="$TOOLS:/usr/bin:/bin"
  run language_server_wanted
  assert_failure
  assert_output --partial "is installed in ${TS_LANGUAGE_SERVER_PREFIX}/bin, but your PATH finds no typescript-language-server"
  assert_output --partial "Put ${TS_LANGUAGE_SERVER_PREFIX}/bin on your PATH"
}

@test "a language server of the person's own that PATH finds first is left alone and named" {
  server_at "$TOOLS/theirs" 4.0.0
  PATH="$TOOLS/theirs:$PATH"
  run language_server_wanted
  assert_failure
  assert_output --partial "your PATH finds ${TOOLS}/theirs/typescript-language-server first, version 4.0.0"
  assert_equal "$("$TOOLS/theirs/typescript-language-server" --version)" 4.0.0
}

@test "without Claude Code setup ends well wherever PATH points: nothing is fetched for it, and what is left out, why, and how to add it later are said" {
  rm "$TOOLS/claude"
  PATH="$TOOLS:/usr/bin:/bin"
  run dev_tools_set_up
  assert_success
  assert_line --index 0 "Skipped the TypeScript language server, which only Claude Code runs: Claude Code (claude) is not on your PATH. Once it is installed, npm run setup adds it."
  assert_line --index 1 --partial "Skipped Claude Code's typescript-lsp@claude-plugins-official plugin"
  assert_equal "${#lines[@]}" 2
  assert_equal "$(calls)" ""
}

@test "with Claude Code on PATH setup gives it both the language server and the plugin" {
  run dev_tools_set_up
  assert_success
  run calls
  assert_line --partial "npm install --global --prefix ${TS_LANGUAGE_SERVER_PREFIX}"
  assert_line "claude plugin install typescript-lsp@claude-plugins-official --scope user"
}

@test "without Claude Code on PATH setup skips the plugin, saying what it skipped, why, and the command that adds it later" {
  rm "$TOOLS/claude"
  run typescript_lsp_plugin_wanted
  assert_success
  assert_output "Skipped Claude Code's typescript-lsp@claude-plugins-official plugin: Claude Code (claude) is not on your PATH. Once it is installed, claude plugin install typescript-lsp@claude-plugins-official --scope user adds it."
}

@test "Claude Code without the TypeScript plugin gets it installed for the person alone" {
  echo '[{"id":"something-else@claude-plugins-official","enabled":true}]' > "$PLUGINS"
  run typescript_lsp_plugin_wanted
  assert_success
  assert_output --partial "from its next start"
  run calls
  assert_output "claude plugin list --json
claude plugin install typescript-lsp@claude-plugins-official --scope user"
}

@test "Claude Code that has the TypeScript plugin on is asked nothing more" {
  echo '[{"id":"typescript-lsp@claude-plugins-official","enabled":true}]' > "$PLUGINS"
  run typescript_lsp_plugin_wanted
  assert_success
  assert_output --partial "is installed already"
  assert_equal "$(calls)" "claude plugin list --json"
}

@test "a TypeScript plugin the person turned off stays off, and setup says what that leaves out and how to turn it on" {
  echo '[{"id":"typescript-lsp@claude-plugins-official","enabled":false}]' > "$PLUGINS"
  run typescript_lsp_plugin_wanted
  assert_success
  assert_output --partial "you turned it off, so it is left off"
  assert_output --partial "claude plugin enable typescript-lsp@claude-plugins-official"
  assert_equal "$(calls)" "claude plugin list --json"
}

@test "a plugin list Claude Code could not give stops setup with its reason" {
  printf '#!/bin/bash\necho "not signed in" >&2\nexit 3\n' > "$TOOLS/claude"
  run typescript_lsp_plugin_wanted
  assert_failure
  assert_output --partial "claude plugin list --json failed"
}
