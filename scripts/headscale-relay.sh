headscale_public_relays() {
  local env="$1"
  [ ! -f "$env" ] || sed -i '/^HEADSCALE_DERP_/d' "$env"
}

headscale_own_relay() {
  local env="$1" address="$2"
  headscale_public_relays "$env"
  ( umask 077; cat >> "$env" <<SETTINGS
HEADSCALE_DERP_SERVER_ENABLED=true
HEADSCALE_DERP_SERVER_REGION_ID=999
HEADSCALE_DERP_SERVER_REGION_CODE=headscale
HEADSCALE_DERP_SERVER_REGION_NAME="Headscale Embedded DERP"
HEADSCALE_DERP_SERVER_STUN_LISTEN_ADDR=0.0.0.0:3478
HEADSCALE_DERP_SERVER_PRIVATE_KEY_PATH=/var/lib/headscale/derp_server_private.key
HEADSCALE_DERP_SERVER_AUTOMATICALLY_ADD_EMBEDDED_DERP_REGION=true
HEADSCALE_DERP_SERVER_IPV4=${address}
HEADSCALE_DERP_URLS=" "
HEADSCALE_DERP_AUTO_UPDATE_ENABLED=false
SETTINGS
  )
}
