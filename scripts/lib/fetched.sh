fetched_why() {
  case "$1" in
    7) echo "it refused the connection (curl 7)" ;;
    28) echo "it did not answer in time (curl 28)" ;;
    6) return 1 ;;
    18|52|55|56|92) echo "the connection to it was cut off (curl $1)" ;;
    *) return 1 ;;
  esac
}

fetched() {
  fetched_url="$1"
  fetched_out="$2"
  fetched_wait=1
  while :; do
    fetched_status=0
    fetched_code="$(curl -sSL --connect-timeout 30 --speed-limit 1024 --speed-time 60 -o "$fetched_out" -w '%{http_code}' "$fetched_url" 2>"$fetched_out.err")" || fetched_status=$?
    if [ "$fetched_status" -eq 0 ]; then
      case "$fetched_code" in
        2??) rm -f "$fetched_out.err"; return 0 ;;
        429|5??) fetched_said="it answered $fetched_code" ;;
        *) rm -f "$fetched_out" "$fetched_out.err"; echo "$fetched_url answered $fetched_code, which asking again will not change" >&2; return 1 ;;
      esac
    elif fetched_said="$(fetched_why "$fetched_status")"; then
      :
    else
      echo "$fetched_url could not be fetched: $(cat "$fetched_out.err" 2>/dev/null) (curl $fetched_status)" >&2
      rm -f "$fetched_out" "$fetched_out.err"
      return 1
    fi
    echo "  $fetched_url: $fetched_said; asking again in $fetched_wait s" >&2
    sleep "$fetched_wait"
    fetched_wait=$((fetched_wait * 2))
    if [ "$fetched_wait" -gt 60 ]; then fetched_wait=60; fi
  done
}
