#!/bin/sh
set -eu
fetch() {
  curl -sS "$ROOT_URL/api/inner"
}
curl -sS "$ROOT_URL/api/top"
fetch
