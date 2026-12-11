fetched_why() {
  case "$1" in
    7) echo "it refused the connection (curl 7)" ;;
    28) echo "it did not answer in time (curl 28)" ;;
    6) return 1 ;;
    18|52|55|56|92) echo "the connection to it was cut off (curl $1)" ;;
    *) return 1 ;;
  esac
}

fetched_handshake() {
  case "$1" in
    *"Connection reset"*|*"unexpected eof"*|*"SSL_ERROR_SYSCALL"*) echo "the connection to it was cut off during the TLS handshake (curl 35)" ;;
    *) return 1 ;;
  esac
}

fetched() {
  fetched_url="$1"
  fetched_out="$2"
  fetched_wait=1
  : > "$fetched_out" || { echo "$fetched_url could not be fetched: $fetched_out cannot be written" >&2; return 1; }
  while :; do
    fetched_status=0
    fetched_code="$(curl -sSfL --connect-timeout 30 -C - -o "$fetched_out" -w '%{http_code}' "$fetched_url" 2>"$fetched_out.err")" || fetched_status=$?
    case "$fetched_status:$fetched_code" in
      0:2??|0:416) rm -f "$fetched_out.err"; return 0 ;;
      0:429|0:5??|22:429|22:5??) fetched_said="it answered $fetched_code" ;;
      0:*|22:*) rm -f "$fetched_out" "$fetched_out.err"; echo "$fetched_url answered $fetched_code, which asking again will not change" >&2; return 1 ;;
      33:*) : > "$fetched_out"; fetched_said="it cannot carry on a download that was cut off (curl 33), so it starts again from the beginning" ;;
      35:*)
        if ! fetched_said="$(fetched_handshake "$(cat "$fetched_out.err" 2>/dev/null)")"; then
          echo "$fetched_url refused the TLS handshake, which asking again will not change: $(cat "$fetched_out.err" 2>/dev/null) (curl 35)" >&2
          rm -f "$fetched_out" "$fetched_out.err"
          return 1
        fi ;;
      *)
        if ! fetched_said="$(fetched_why "$fetched_status")"; then
          echo "$fetched_url could not be fetched: $(cat "$fetched_out.err" 2>/dev/null) (curl $fetched_status)" >&2
          rm -f "$fetched_out" "$fetched_out.err"
          return 1
        fi ;;
    esac
    fetched_have="$(wc -c < "$fetched_out" | tr -d ' ')"
    if [ "$fetched_have" -gt 0 ]; then fetched_said="$fetched_said; it carries on from byte $fetched_have"; fi
    echo "  $fetched_url: $fetched_said; asking again in $fetched_wait s" >&2
    sleep "$fetched_wait"
    fetched_wait=$((fetched_wait * 2))
    if [ "$fetched_wait" -gt 60 ]; then fetched_wait=60; fi
  done
}
