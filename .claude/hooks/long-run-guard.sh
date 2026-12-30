#!/usr/bin/env bash
set -euo pipefail

input=$(cat)
command=$(jq -r '.tool_input.command // ""' <<<"$input")

by_npm='npm[[:space:]].*(ship|soak|release:check|integration:coupled|-live|[[:space:]](t|test|test:all)([^[:alnum:]:_-]|$))'
by_tsx='tsx[[:space:]].*(ship|soak|gather|live)[[:alnum:]-]*\.ts'
[[ "$command" =~ $by_npm || "$command" =~ $by_tsx ]] || exit 0

root="${CLAUDE_PROJECT_DIR:-$(git rev-parse --show-toplevel)}"
exec "$root/node_modules/.bin/tsx" "$root/tests/tiers/long-run-guard.ts" <<<"$input"
