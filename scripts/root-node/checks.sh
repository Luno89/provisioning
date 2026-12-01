#!/usr/bin/env bash
set -euo pipefail

export NODE_OPTIONS="--max-old-space-size=4096"
npm run build --silent
npm run typecheck --silent
npm run lint --silent
