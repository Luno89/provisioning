#!/usr/bin/env bash

HEADSCALE_CONTAINER=provisioning-headscale
HEADSCALE_KEY_LIFE=2160h
HEADSCALE_KEY_RENEW_SECONDS=$((30 * 24 * 3600))
HEADSCALE_KEY_LONGEST_SECONDS=$((90 * 24 * 3600))
HEADSCALE_KEY_RETIRE=""
HEADSCALE_KEY_RENEWED=0

headscale_key_prefix() {
  local rest="${1#hskey-api-}"
  echo "hskey-api-${rest:0:12}-***"
}

headscale_key_seconds_left() {
  local prefix="$1" listed
  listed="$(docker exec "$HEADSCALE_CONTAINER" headscale apikeys list -o json)" || return 1
  printf '%s' "$listed" | node -e 'let s="";process.stdin.on("data",(d)=>s+=d).on("end",()=>{const key=JSON.parse(s||"[]").find((k)=>k.prefix===process.argv[1]);console.log(key?`${key.id} ${Number(key.expiration?.seconds??0)-Math.floor(Date.now()/1000)}`:"")})' "$prefix"
}

headscale_key_renew() {
  local file="$1" current found left made
  current="$(grep -E '^HEADSCALE_API_KEY=' "$file" | tail -1 | cut -d= -f2- || true)"
  if [ -n "$current" ]; then
    found="$(headscale_key_seconds_left "$(headscale_key_prefix "$current")")" || { echo "Headscale did not list its API keys" >&2; return 1; }
    if [ -n "$found" ]; then
      left="${found#* }"
      if [ "$left" -gt "$HEADSCALE_KEY_RENEW_SECONDS" ] && [ "$left" -le "$HEADSCALE_KEY_LONGEST_SECONDS" ]; then
        echo "root's Headscale API key has $((left / 86400)) days left"
        return 0
      fi
      HEADSCALE_KEY_RETIRE="${found%% *}"
    fi
  fi
  made="$(docker exec "$HEADSCALE_CONTAINER" headscale apikeys create --expiration "$HEADSCALE_KEY_LIFE")" || { echo "Headscale did not make an API key" >&2; return 1; }
  case "$made" in hskey-api-*) ;; *) echo "Headscale answered something other than an API key when asked for one" >&2; return 1 ;; esac
  if grep -q '^HEADSCALE_API_KEY=' "$file"; then
    sed -i "s|^HEADSCALE_API_KEY=.*|HEADSCALE_API_KEY=${made}|" "$file"
  else
    echo "HEADSCALE_API_KEY=${made}" >> "$file"
  fi
  HEADSCALE_KEY_RENEWED=1
  echo "root's Headscale API key is new, good for 90 days; an update renews it once fewer than 30 are left"
}

headscale_key_retire() {
  [ -n "$HEADSCALE_KEY_RETIRE" ] || return 0
  docker exec "$HEADSCALE_CONTAINER" headscale apikeys expire --id "$HEADSCALE_KEY_RETIRE" --force >/dev/null || { echo "Headscale did not expire the API key root used before (id ${HEADSCALE_KEY_RETIRE})" >&2; return 1; }
  echo "the Headscale API key root used before is expired"
  HEADSCALE_KEY_RETIRE=""
}
