#!/usr/bin/env bash
. "$(dirname "${BASH_SOURCE[0]}")/listening.sh"

WATCH_DIR="${WATCH_DIR:-/var/lib/koala-watch}"
REPO_DIR="${REPO_DIR:-/opt/nowrinkles}"
METRICS_FILE="${METRICS_FILE:-/var/lib/koala-backup/metrics/root-watch.json}"
UPDATING="${UPDATING:-/run/koala-watch/updating}"
INSTALLED="${INSTALLED:-/etc/koala/root-watch-installed}"
HOST="${HOST:-}"
SERVICE="${SERVICE:-nowrinkles}"
PULSE="koala-watch: checked"
CHECK_UNIT=koala-watch-check.service
REFUSED_BURST=20
REFUSED_WITHIN=600
REFUSED_QUIET=3600
NAMED_AT_MOST=10
SENT_KEPT_DAYS=30
MAIL_AT_ONCE=200
TAB=$'\t'

die() { echo "$1" >&2; exit 1; }

watch_folders() { mkdir -p "$WATCH_DIR"/queue "$WATCH_DIR"/sent "$WATCH_DIR"/tmp "$WATCH_DIR"/last "$WATCH_DIR"/seen; }

put() { printf '%s\n' "$2" > "$WATCH_DIR/tmp/put.$BASHPID" && mv -f "$WATCH_DIR/tmp/put.$BASHPID" "$1"; }

plain() { LC_ALL=C tr -c '[:print:]\n' '?'; }

when() { date -u -d "@$1" '+%Y-%m-%d %H:%M:%S UTC'; }

event() {
  local kind="$1" at="$2" key="$3" title="$4" body="$5" name
  name="${at}-${kind}-${key}"
  if [ -e "$WATCH_DIR/queue/$name" ] || [ -e "$WATCH_DIR/sent/$name" ]; then return 0; fi
  put "$WATCH_DIR/last/$kind" "$at"
  printf '%s\n%s\n\n%s\n' "$title" "$(when "$at")" "$body" | plain > "$WATCH_DIR/tmp/$name"
  mv "$WATCH_DIR/tmp/$name" "$WATCH_DIR/queue/$name"
}

points() {
  local label="$1" folder="$2" file out="" now
  now="$(date +%s)"
  for file in "$WATCH_DIR/$folder"/*; do
    [ -f "$file" ] || continue
    out="${out}${out:+,}{\"attributes\":[{\"key\":\"${label}\",\"value\":{\"stringValue\":\"$(basename "$file")\"}}],\"asInt\":\"$(cat "$file")\",\"timeUnixNano\":\"${now}000000000\"}"
  done
  printf '%s' "$out"
}

mail_waiting() {
  local at="$1" file oldest="$1"
  for file in "$WATCH_DIR"/queue/*; do
    [ -f "$file" ] || continue
    file="$(basename "$file")"
    if [ "${file%%-*}" -lt "$oldest" ]; then oldest="${file%%-*}"; fi
  done
  echo $((at - oldest))
}

measured() {
  local at="$1" seen last now metrics
  now="$(date +%s)"
  exec {METRICS_LOCK}>"$WATCH_DIR/tmp/metrics.lock"
  flock "$METRICS_LOCK"
  seen="$(points part seen)"
  last="$(points kind last)"
  metrics="{\"name\":\"koala_root_watch_mail_waiting_seconds\",\"description\":\"How long the oldest event about root has waited to be mailed\",\"gauge\":{\"dataPoints\":[{\"asInt\":\"$(mail_waiting "$at")\",\"timeUnixNano\":\"${now}000000000\"}]}}"
  [ -z "$seen" ] || metrics="${metrics},{\"name\":\"koala_root_watch_last_seen_seconds\",\"description\":\"When each part of root's watch last ran, in unix seconds\",\"gauge\":{\"dataPoints\":[${seen}]}}"
  [ -z "$last" ] || metrics="${metrics},{\"name\":\"koala_root_watch_event_seconds\",\"description\":\"When something of each kind last happened on root, in unix seconds\",\"gauge\":{\"dataPoints\":[${last}]}}"
  printf '{"resourceMetrics":[{"resource":{"attributes":[{"key":"service.name","value":{"stringValue":"koala-root-watch"}}]},"scopeMetrics":[{"scope":{"name":"koala-root-watch"},"metrics":[%s]}]}]}\n' "$metrics" > "$METRICS_FILE"
  exec {METRICS_LOCK}>&-
}

field() {
  local text byte bytes="" pattern="\"$2\":\"(([^\"\\\\]|\\\\.)*)\"" array="\"$2\":\\[([0-9,]*)\\]"
  FIELD=""
  if [[ "$1" =~ $pattern ]]; then
    text="${BASH_REMATCH[1]}"
    text="${text//\\\//\/}"
    text="${text//\\\"/\"}"
    text="${text//\\n/ }"
    text="${text//\\t/ }"
    FIELD="${text//\\\\/\\}"
  elif [[ "$1" =~ $array ]]; then
    for byte in ${BASH_REMATCH[1]//,/ }; do
      if [ "$byte" -ge 32 ] && [ "$byte" -lt 127 ]; then bytes="${bytes}\\x$(printf %x "$byte")"; else bytes="${bytes}?"; fi
    done
    printf -v FIELD '%b' "$bytes"
  fi
}

refused() {
  local at="$1" from="$2" as="$3" began count tries
  printf '%s\t%s\t%s\n' "$at" "$from" "$as" >> "$WATCH_DIR/refused"
  if [ -f "$WATCH_DIR/burst" ]; then
    read -r began count _ < "$WATCH_DIR/burst"
    put "$WATCH_DIR/burst" "$began $((count + 1)) $at"
    awk -F'\t' '!seen[$2]++' "$WATCH_DIR/refused" | tail -n 1000 > "$WATCH_DIR/tmp/refused" && mv "$WATCH_DIR/tmp/refused" "$WATCH_DIR/refused"
    return 0
  fi
  awk -F'\t' -v after=$((at - REFUSED_WITHIN)) '$1 > after' "$WATCH_DIR/refused" > "$WATCH_DIR/tmp/refused" && mv "$WATCH_DIR/tmp/refused" "$WATCH_DIR/refused"
  tries="$(wc -l < "$WATCH_DIR/refused")"
  [ "$tries" -ge "$REFUSED_BURST" ] || return 0
  began="$(head -n1 "$WATCH_DIR/refused" | cut -f1)"
  event ssh-refused "$at" began 'Someone keeps trying to sign in to root over SSH and is refused' \
    "$(printf 'Refused %s times since %s, and none got in.\nFrom: %s\nTried as: %s\nThis is not mailed again until it stops; a sign-in that gets in always is.' "$tries" "$(when "$began")" "$(first_of 2)" "$(first_of 3)")"
  put "$WATCH_DIR/burst" "$began $tries $at"
}

first_of() {
  cut -f"$1" "$WATCH_DIR/refused" | sort | uniq -c | sort -rn | awk -v most="$NAMED_AT_MOST" 'NR <= most { $1 = ""; sub(/^ /, ""); out = out (out ? ", " : "") $0 } END { print out (NR > most ? " and " NR - most " more" : "") }'
}

burst_over() {
  local at="$1" began count last from
  [ -f "$WATCH_DIR/burst" ] || return 0
  read -r began count last < "$WATCH_DIR/burst"
  [ $((at - last)) -gt "$REFUSED_QUIET" ] || return 0
  from="$(cut -f2 "$WATCH_DIR/refused" | sort -u | wc -l)"
  event ssh-refused "$at" ended "The refused sign-ins to root over SSH stopped: ${count} attempts from ${from} addresses" \
    "$(printf 'Between %s and %s, and none of them got in.\nFrom: %s' "$(when "$began")" "$(when "$last")" "$(first_of 2)")"
  rm -f "$WATCH_DIR/burst" "$WATCH_DIR/refused"
}

pulse() {
  put "$WATCH_DIR/seen/journal" "$1"
  burst_over "$1"
  measured "$1"
}

ssh_said() {
  local at="$1" key="$2" said="$3" with
  if [[ "$said" =~ ^Accepted\ ([a-z/-]+)\ for\ (.+)\ from\ ([^ ]+)\ port\ [0-9]+\ ssh2(:\ ([A-Z0-9-]+)\ (SHA256:[A-Za-z0-9+/=]+))? ]]; then
    with="by ${BASH_REMATCH[1]}"
    [ -z "${BASH_REMATCH[6]}" ] || with="the ${BASH_REMATCH[5]} key ${BASH_REMATCH[6]}"
    event ssh "$at" "$key" "${BASH_REMATCH[2]} signed in to root over SSH from ${BASH_REMATCH[3]}" "With ${with}."
  elif [[ "$said" =~ ^Invalid\ user\ (.*)\ from\ ([^ ]+)\ port ]]; then
    refused "$at" "${BASH_REMATCH[2]}" "${BASH_REMATCH[1]}"
  elif [[ "$said" =~ ^User\ (.+)\ from\ ([^ ]+)\ not\ allowed\ because ]]; then
    refused "$at" "${BASH_REMATCH[2]}" "${BASH_REMATCH[1]}"
  elif [[ "$said" =~ ^(Connection\ closed\ by|Connection\ reset\ by|Disconnected\ from|Disconnecting)\ authenticating\ user\ ([^ ]+)\ ([^ ]+)\ port ]]; then
    refused "$at" "${BASH_REMATCH[3]}" "${BASH_REMATCH[2]}"
  fi
}

sudo_said() {
  local at="$1" key="$2" said="$3" who about command as=root why title
  [[ "$said" =~ ^\ *([^ ]+)\ :\ (.+)$ ]] || return 0
  who="${BASH_REMATCH[1]}"
  about="${BASH_REMATCH[2]}"
  case "$about" in *'COMMAND='*) ;; *) return 0 ;; esac
  command="${about#*COMMAND=}"
  command="${command%% *}"
  about="${about%%COMMAND=*}"
  if [[ "$about" =~ USER=([^ ]+)\ \; ]]; then as="${BASH_REMATCH[1]}"; fi
  why="${about%% ; *}"
  if [[ "$why" =~ ^[A-Z]+= ]]; then
    title="${who} used sudo on root to run ${command} as ${as}"
  else
    title="${who} was refused sudo on root (${why}) to run ${command} as ${as}"
  fi
  event sudo "$at" "$key" "$title" 'What it was given is left out here, since it can hold a secret; on root, journalctl -t sudo shows the whole command.'
}

heard() {
  local line="$1" cursor at who unit said key
  field "$line" __CURSOR; cursor="$FIELD"
  field "$line" __REALTIME_TIMESTAMP; at="${FIELD:0:-6}"
  field "$line" SYSLOG_IDENTIFIER; who="$FIELD"
  field "$line" _SYSTEMD_UNIT; unit="$FIELD"
  field "$line" MESSAGE; said="$FIELD"
  key="$(printf '%s' "$cursor" | sha256sum | cut -c1-16)"
  case "$who" in
    sshd|sshd-session) ssh_said "$at" "$key" "$said" ;;
    sudo) sudo_said "$at" "$key" "$said" ;;
    *) if [ "$unit" = "$CHECK_UNIT" ] && [ "$said" = "$PULSE" ]; then pulse "$at"; fi ;;
  esac
  put "$WATCH_DIR/cursor" "$cursor"
}

first_place() {
  local last
  last="$(journalctl --lines=1 --output=json --output-fields=MESSAGE --quiet)"
  field "$last" __CURSOR
  [ -n "$FIELD" ] || die "root's journal cannot be read, so nobody can be told who signs in"
  put "$WATCH_DIR/cursor" "$FIELD"
}

follow() {
  local line
  [ -s "$WATCH_DIR/cursor" ] || first_place
  while IFS= read -r line; do
    heard "$line"
  done < <(journalctl --follow --no-tail --all --quiet --output=json --output-fields=MESSAGE,SYSLOG_IDENTIFIER,_SYSTEMD_UNIT --after-cursor="$(cat "$WATCH_DIR/cursor")" \
    SYSLOG_IDENTIFIER=sshd SYSLOG_IDENTIFIER=sshd-session SYSLOG_IDENTIFIER=sudo + _SYSTEMD_UNIT="$CHECK_UNIT")
  die "root's journal stopped being followed"
}

people() {
  awk -F: '{ printf "user\t%s\tuid %s, group %s, home %s, shell %s\t\n", $1, $3, $4, $6, $7 }' "$HOST/etc/passwd"
  awk -F: '{ printf "group\t%s\tgid %s, members %s\t\n", $1, $3, ($4 == "" ? "none" : $4) }' "$HOST/etc/group"
}

keys() {
  local homes home file line print
  homes="$(cut -d: -f6 "$HOST/etc/passwd" | sort -u)"
  for home in $homes; do
    for file in "$home/.ssh/authorized_keys" "$home/.ssh/authorized_keys2"; do
      [ -f "$HOST$file" ] || continue
      while IFS= read -r line || [ -n "$line" ]; do
        [[ "$line" =~ ^[[:space:]]*(#|$) ]] && continue
        print="$(ssh-keygen -lf - <<< "$line" 2>/dev/null | awk '{ print $2 }')" || print=""
        printf 'key\t%s %s\t%s\t\n' "$file" "${print:-a line that is no key}" "$(printf '%s' "$line" | sha256sum | cut -d' ' -f1)"
      done < "$HOST$file"
    done
  done
}

checksums() {
  local kind="$1" path found=()
  shift
  for path in "$@"; do [ ! -e "$HOST$path" ] || found+=("$HOST$path"); done
  [ "${#found[@]}" -gt 0 ] || return 0
  find "${found[@]}" -type f -print0 | sort -z | xargs -0 -r sha256sum | while read -r sum path; do
    printf '%s\t%s\t%s\t\n' "$kind" "${path#"$HOST"}" "$sum"
  done
}

watched_files() {
  checksums sudoers /etc/sudoers /etc/sudoers.d
  checksums ssh /etc/ssh/sshd_config /etc/ssh/sshd_config.d
  checksums cron /etc/crontab /etc/anacrontab /etc/cron.d /etc/cron.hourly /etc/cron.daily /etc/cron.weekly /etc/cron.monthly /var/spool/cron
  checksums unit-file /etc/systemd/system
  checksums program /usr/local/bin /usr/local/sbin /usr/local/libexec
  checksums koala /etc/koala/release-signers /etc/koala/admin-user /etc/koala/ssh-over-mesh /etc/koala/caddy-tls
}

starts_itself() {
  systemctl list-unit-files --state=enabled,enabled-runtime --no-legend --plain | awk '{ printf "unit\t%s\tenabled\t\n", $1 }'
  systemctl list-units --type=timer --all --no-legend --plain | awk '{ printf "timer\t%s\tset\t\n", $1 }'
}

selinux() { printf 'selinux\tmode\t%s\t\n' "$(getenforce)"; }

firewall() {
  local zones policies default
  zones="$(firewall-cmd --list-all-zones)" || return 1
  policies="$(firewall-cmd --list-all-policies)" || return 1
  default="$(firewall-cmd --get-default-zone)" || return 1
  printf '%s\n' "$zones" | described zone
  printf '%s\n' "$policies" | described policy
  printf 'firewall\tdefault zone\t%s\t\n' "$default"
  checksums firewall /etc/firewalld/zones /etc/firewalld/policies /etc/firewalld/services /etc/firewalld/direct.xml /etc/firewalld/firewalld.conf | grep -v '\.old'$'\t' || true
}

described() {
  awk -v what="$1" '
    function told() { if (name != "") printf "firewall\t%s %s\t%s\t\n", what, name, said }
    /^[^ \t]/ { told(); name = $1; said = ""; next }
    /^[ \t]*$/ || /^  interfaces:/ { next }
    { gsub(/\t/, " "); sub(/^ +/, ""); sub(/ +$/, ""); if ($0 !~ /:$/) said = said (said ? "; " : "") $0 }
    END { told() }'
}

repo_git() { git -C "$REPO_DIR" -c safe.directory="$REPO_DIR" -c core.quotePath=false "$@"; }

release_files() {
  local commit listed path wanted there
  commit="$(repo_git rev-parse HEAD)" || return 1
  printf 'release\tcheckout\t%s\t\n' "$commit"
  listed="$(mktemp "$WATCH_DIR/tmp/tree.XXXXXX")"
  there="$(mktemp "$WATCH_DIR/tmp/there.XXXXXX")"
  repo_git ls-tree -r "$commit" | awk '$2 == "blob" && $1 != "120000"' | cut -d' ' -f3- > "$listed"
  while IFS="$TAB" read -r wanted path; do
    if [ -f "$REPO_DIR/$path" ]; then printf '%s\t%s\n' "$wanted" "$path"; else printf 'release-file\t%s\tmissing\t\n' "$path" >&3; fi
  done < "$listed" 3>&1 > "$there"
  ( cd "$REPO_DIR" && cut -f2- "$there" | git hash-object --stdin-paths --no-filters ) | paste - "$there" | awk -F'\t' '$1 != $2 { printf "release-file\t%s\t%s\t\n", $3, $1 }'
  rm -f "$listed" "$there"
  repo_git ls-files --others --exclude-standard | awk '{ printf "release-file\t%s\tnot in the release\t\n", $0 }'
}

caddy_routes() {
  local folder="$REPO_DIR/apps/backend/data/caddy" file left mesh='100\.(6[4-9]|[7-9][0-9]|1[01][0-9]|12[0-7])\.[0-9]{1,3}\.[0-9]{1,3}:3032[01]'
  [ -d "$folder" ] || return 0
  find "$folder" -type f | sort | while IFS= read -r file; do
    left="$(grep -vE "^[[:space:]]*(@(instance|apps)_[a-z0-9-]+ (host|header_regexp Host) [^ ]+|handle @(instance|apps)_[a-z0-9-]+ \{|reverse_proxy ${mesh} \{|transport http \{|(read|write)_timeout 0|import koala_tls|\*\.[a-z0-9.-]+ \{|\}|)$" "$file" || true)"
    [ -z "$left" ] || printf 'caddy\t%s\t%s\t\n' "${file#"$REPO_DIR/"}" "$(printf '%s' "$left" | sha256sum | cut -d' ' -f1)"
  done
}

mesh_address() { ip -4 -o addr show tailscale0 2>/dev/null | awk '{ sub(/\/.*/, "", $4); print $4; exit }'; }

listeners() {
  local said mesh
  unexpected_listeners || return 1
  mesh="$(mesh_address)"
  said="$(listens_privately "${mesh:-127.0.0.1}" 2>&1)" || printf 'exposed\t%s\topen\t\n' "$said"
}

part() {
  local kinds="$1" said complaint kind
  shift
  complaint="$(mktemp "$WATCH_DIR/tmp/said.XXXXXX")"
  if said="$(set -o pipefail; "$@" 2>"$complaint")"; then
    [ -z "$said" ] || printf '%s\n' "$said"
  else
    said="$(tr '\t\n' '  ' < "$complaint" | sed 's/ *$//')"
    for kind in $kinds; do printf 'unreadable\t%s\t%s\t\n' "$kind" "${said:-it said nothing}"; done
  fi
  rm -f "$complaint"
}

state_now() {
  part 'user group' people
  part key keys
  part 'sudoers ssh cron unit-file program koala' watched_files
  part 'unit timer' starts_itself
  part selinux selinux
  part firewall firewall
  part 'release release-file' release_files
  part caddy caddy_routes
  part 'listen exposed' listeners
}

read_now() {
  NOW="$WATCH_DIR/tmp/now"
  state_now | sort -u > "$NOW.read"
  [ -f "$WATCH_DIR/known" ] || : > "$NOW.kept"
  [ ! -f "$WATCH_DIR/known" ] || awk -F'\t' 'first { if ($1 == "unreadable") lost[$2] = 1; next } $1 in lost' first=1 "$NOW.read" first=0 "$WATCH_DIR/known" > "$NOW.kept"
  sort -u "$NOW.read" "$NOW.kept" > "$NOW"
}

differences() {
  awk -F'\t' -v OFS='\t' '
    first { was[$1 OFS $2] = $3; next }
    { id = $1 OFS $2; here[id] = 1 }
    !(id in was) { print "new", $1, $2, $3, "", $4; next }
    was[id] != $3 { print "changed", $1, $2, $3, was[id], $4 }
    END { for (id in was) if (!(id in here) && id !~ /^(listen|unreadable|exposed)\t/) print "gone", id, "", was[id], "" }
  ' first=1 "$1" first=0 "$2" | sort
}

PEOPLE_KINDS='^(new|gone|changed)\t(user|group|key|sudoers|selinux)\t'

only_people() { grep -P "$PEOPLE_KINDS" || true; }

not_told() {
  awk -F'\t' 'first { told[$1 FS $2 FS $3 FS $4] = 1; next } !(($1 FS $2 FS $3 FS $4) in told)' first=1 "$WATCH_DIR/reported" first=0 -
}

files_of() {
  case "$1" in
    sudoers) echo 'the sudo rules in' ;;
    ssh) echo "the SSH server's settings in" ;;
    cron) echo 'the scheduled jobs in' ;;
    unit-file) echo 'the service file' ;;
    program) echo 'the program' ;;
    koala) echo "Koala's own setting" ;;
    release-file) echo "the installed release's file" ;;
  esac
}

part_named() {
  case "$1" in
    user|group) echo 'the users and groups' ;;
    key) echo 'the SSH keys' ;;
    unit|timer) echo 'what starts by itself' ;;
    firewall) echo 'the firewall' ;;
    release|release-file) echo "the installed release's files" ;;
    listen|exposed) echo 'what listens on the network' ;;
    caddy) echo "Caddy's routes" ;;
    selinux) echo "SELinux's mode" ;;
    *) echo "the files of ${1}" ;;
  esac
}

sentence() {
  local change="$1" kind="$2" name="$3" value="$4" was="$5" detail="$6"
  case "$kind/$change" in
    user/new) echo "a new user, ${name} (${value})" ;;
    group/new) echo "a new group, ${name} (${value})" ;;
    user/gone|group/gone) echo "the ${kind} ${name} is gone" ;;
    user/changed|group/changed) echo "the ${kind} ${name} changed from ${was} to ${value}" ;;
    key/new) echo "a new SSH key in ${name% SHA256:*}: SHA256:${name#* SHA256:}" ;;
    key/gone) echo "an SSH key is gone from ${name% SHA256:*}: SHA256:${name#* SHA256:}" ;;
    key/changed) echo "what an SSH key in ${name% SHA256:*} may do changed: SHA256:${name#* SHA256:}" ;;
    unit/new) echo "${name} now starts by itself" ;;
    unit/gone) echo "${name} no longer starts by itself" ;;
    timer/new) echo "a new timer, ${name}" ;;
    timer/gone) echo "the timer ${name} is gone" ;;
    listen/*) echo "something new listens on ${name}${detail:+ (${detail})}" ;;
    exposed/*) echo "$name" ;;
    selinux/*) echo "SELinux went from ${was:-unknown} to ${value:-unknown}" ;;
    release/*) echo "the checkout Koala runs from moved from ${was:0:12} to ${value:0:12}, and not by an update" ;;
    caddy/gone) echo "a route in ${name} that Koala did not write is gone" ;;
    caddy/*) echo "Caddy is given a route in ${name} that Koala did not write" ;;
    firewall/changed) case "$name" in /*) echo "the firewall's file ${name} changed" ;; *) echo "the firewall's ${name} changed from \"${was}\" to \"${value}\"" ;; esac ;;
    firewall/new) case "$name" in /*) echo "a new firewall file, ${name}" ;; *) echo "a new firewall ${name}: \"${value}\"" ;; esac ;;
    firewall/gone) echo "the firewall's ${name} is gone" ;;
    unreadable/*) echo "$(part_named "$name") could not be read (${value})" ;;
    release-file/new) case "$value" in
        missing) echo "$(files_of "$kind") ${name} is missing" ;;
        'not in the release') echo "a file the release does not have, ${name}" ;;
        *) echo "$(files_of "$kind") ${name} is not as released" ;;
      esac ;;
    release-file/gone) echo "$(files_of "$kind") ${name} is as released again" ;;
    */new) echo "$(files_of "$kind") ${name} are new" | sed -E '/the (service file|program)|own setting/ s/ are new$/ is new/' ;;
    */gone) echo "$(files_of "$kind") ${name} are gone" | sed -E '/the (service file|program)|own setting/ s/ are gone$/ is gone/' ;;
    *) echo "$(files_of "$kind") ${name} changed" ;;
  esac
}

tell_differences() {
  local at="$1" file="$2" change kind name value was detail said=() title
  [ -s "$file" ] || return 0
  while IFS=$'\x1f' read -r change kind name value was detail; do
    said+=("$(sentence "$change" "$kind" "$name" "$value" "$was" "$detail")")
  done < <(tr '\t' '\037' < "$file")
  if [ "${#said[@]}" -eq 1 ]; then title="Root changed: ${said[0]}"; else title="Root changed in ${#said[@]} ways"; fi
  event change "$at" "$(sha256sum < "$file" | cut -c1-16)" "$title" \
    "$(printf -- '- %s\n' "${said[@]}"; printf '\nNo update of Koala did this. Each is told once. If it was you, sudo bash /usr/local/libexec/koala-watch/root-watch.sh accept records root as it is now.')"
}

readable_again() {
  local at="$1" kinds kind named=""
  kinds="$(awk -F'\t' 'first { if ($1 == "unreadable") lost[$2] = 1; next } $1 == "unreadable" && !($2 in lost) { print $2 }' first=1 "$NOW" first=0 "$WATCH_DIR/known")"
  [ -n "$kinds" ] || return 0
  for kind in $kinds; do case "$named" in *"$(part_named "$kind")"*) ;; *) named="${named}${named:+, }$(part_named "$kind")" ;; esac; done
  awk -F'\t' -v kinds=" $(printf '%s' "$kinds" | tr '\n' ' ') " 'first { if (index(kinds, " " $1 " ")) print; next } !($1 == "unreadable" && index(kinds, " " $2 " "))' first=1 "$NOW" first=0 "$WATCH_DIR/known" | sort -u > "$WATCH_DIR/tmp/known"
  event change "$at" readable "Root is watched in full again: ${named} can be read, and is recorded as it is now" 'It could not be read when the state of root was recorded, so what changed there before now was not told.'
  mv "$WATCH_DIR/tmp/known" "$WATCH_DIR/known"
}

command_of() { tr '\0' ' ' < "/proc/$1/cmdline" 2>/dev/null; }

update_runs() {
  local pid
  [ -s "$UPDATING" ] || return 1
  pid="$(cat "$UPDATING")"
  [[ "$pid" =~ ^[0-9]+$ ]] && [[ "$(command_of "$pid")" == *update.sh* ]]
}

backend_started_since_install() {
  local started
  systemctl is-active --quiet "$SERVICE" || return 1
  started="$(systemctl show "$SERVICE" -p ActiveEnterTimestamp --value)"
  [ -n "$started" ] && [ "$(date -d "$started" +%s)" -ge "$(stat -c %Y "$INSTALLED")" ]
}

known_first() {
  local at="$1"
  cp "$NOW" "$WATCH_DIR/tmp/known"
  : > "$WATCH_DIR/reported"
  event change "$at" first 'Root is watched from now on' "$(
    printf 'From now on you are mailed each SSH sign-in and each use of sudo on root, and anything below that changes. Look through what root has today, since only what changes after this is told.\n\nSSH keys that may sign in:\n'
    awk -F'\t' '$1 == "key" { print "- " $2 }' "$NOW"
    printf '\nPeople with a shell:\n'
    awk -F'\t' '$1 == "user" && $3 !~ /(nologin|false|sync|halt|shutdown)$/ { print "- " $2 " (" $3 ")" }' "$NOW"
    printf '\nListening beyond what Koala itself opens (the firewall lets in only ports %s):\n' "$PUBLIC_PORTS"
    awk -F'\t' '$1 == "listen" { print "- " $2 }' "$NOW"
    awk -F'\t' '$1 == "unreadable" { print "\nCould not be read: " $2 " (" $3 ")" }' "$NOW")"
  mv "$WATCH_DIR/tmp/known" "$WATCH_DIR/known"
}

checked() {
  put "$WATCH_DIR/seen/check" "$1"
  find "$WATCH_DIR/sent" -type f -mtime "+$SENT_KEPT_DAYS" -delete
  measured "$1"
  echo "$PULSE"
}

check() {
  local at="$1" all="$WATCH_DIR/tmp/all" told="$WATCH_DIR/tmp/told"
  if [ ! -f "$WATCH_DIR/known" ]; then
    if backend_started_since_install; then read_now; known_first "$at"; fi
    checked "$at"
    return 0
  fi
  touch "$WATCH_DIR/reported"
  read_now
  readable_again "$at"
  if update_runs; then differences "$WATCH_DIR/known" "$NOW" | only_people > "$all"; else differences "$WATCH_DIR/known" "$NOW" > "$all"; fi
  not_told < "$all" > "$told"
  tell_differences "$at" "$told"
  { cat "$all"; grep -P '^new\tlisten\t' "$WATCH_DIR/reported" || true; } | sort -u > "$WATCH_DIR/tmp/reported"
  mv "$WATCH_DIR/tmp/reported" "$WATCH_DIR/reported"
  checked "$at"
}

record() {
  local at="$1" told="$WATCH_DIR/tmp/told"
  read_now
  if [ ! -f "$WATCH_DIR/known" ]; then
    known_first "$at"
  else
    touch "$WATCH_DIR/reported"
    differences "$WATCH_DIR/known" "$NOW" | only_people | not_told > "$told"
    tell_differences "$at" "$told"
    awk -F'\t' 'first { has[$1] = 1; next } !($1 == "unreadable" && ($2 in has))' first=1 "$NOW" first=0 "$NOW" > "$WATCH_DIR/tmp/known"
    mv "$WATCH_DIR/tmp/known" "$WATCH_DIR/known"
    : > "$WATCH_DIR/reported"
  fi
  checked "$at"
}

smtp_open() {
  if ! { exec {SMTP}<>"/dev/tcp/${WATCH_SMTP%:*}/${WATCH_SMTP##*:}"; } 2>/dev/null; then
    SAID="nothing answers at ${WATCH_SMTP}, root's mail server"
    return 1
  fi
}

smtp_heard() {
  local line
  while IFS= read -r line <&"$SMTP"; do
    line="${line%$'\r'}"
    [ "${line:3:1}" = - ] && continue
    SAID="$line"
    [ "${line:0:3}" = "$1" ]
    return
  done
  SAID="root's mail server closed the connection"
  return 1
}

smtp_say() {
  printf '%s\r\n' "$2" >&"$SMTP"
  smtp_heard "$1"
}

deliver() {
  local subject="$1" file="$2"
  smtp_open || return 1
  smtp_heard 220 \
    && smtp_say 250 "EHLO ${WATCH_NAME}" \
    && smtp_say 250 "MAIL FROM:<${WATCH_MAIL_FROM}>" \
    && smtp_say 250 "RCPT TO:<${WATCH_MAIL_TO}>" \
    && smtp_say 354 DATA \
    && {
      printf 'From: Koala <%s>\r\nTo: <%s>\r\nSubject: %s\r\nDate: %s\r\nMessage-ID: <%s@%s>\r\nMIME-Version: 1.0\r\nContent-Type: text/plain; charset=us-ascii\r\n\r\n' \
        "$WATCH_MAIL_FROM" "$WATCH_MAIL_TO" "$subject" "$(date -uR)" "$(sha256sum < "$file" | cut -c1-32)" "$WATCH_NAME"
      cut -c1-900 "$file" | sed -e 's/^\./../' -e 's/$/\r/'
    } >&"$SMTP" \
    && smtp_say 250 . || { exec {SMTP}>&-; return 1; }
  printf 'QUIT\r\n' >&"$SMTP" || true
  exec {SMTP}>&-
}

send() {
  local waiting file mail="$WATCH_DIR/tmp/mail" subject
  while :; do
    mapfile -t waiting < <(find "$WATCH_DIR/queue" -type f -printf '%f\n' | sort -n | head -n "$MAIL_AT_ONCE")
    [ "${#waiting[@]}" -gt 0 ] || return 0
    subject="$(head -n1 "$WATCH_DIR/queue/${waiting[0]}" | cut -c1-180)"
    [ "${#waiting[@]}" -eq 1 ] || subject="${#waiting[@]} things happened on root"
    {
      for file in "${waiting[@]}"; do cat "$WATCH_DIR/queue/$file"; printf '\n----\n\n'; done
      printf 'If this was not you, docs/runbook.md, "Someone got in", says what to do first.\nSent by root itself (%s), whether or not Koala is running there.\n' "$WATCH_NAME"
    } > "$mail"
    deliver "${WATCH_NAME}: ${subject}" "$mail" || die "root's mail server did not take the message, so ${#waiting[@]} event(s) stay queued: ${SAID}"
    for file in "${waiting[@]}"; do mv "$WATCH_DIR/queue/$file" "$WATCH_DIR/sent/$file"; done
    measured "$(date +%s)"
  done
}

accept() {
  [ "$(id -u)" -eq 0 ] || die "Run as root: this has the watch take root as it is now for the state it knows."
  systemctl start koala-watch-record.service || die "root's state was not recorded: journalctl -u koala-watch-record.service says why"
  echo "Root's state is recorded as it is now; the watch tells what changes from here."
}

main() {
  set -euo pipefail
  umask 077
  case "${1:-}" in
    accept) accept; return ;;
    follow|check|record|send) watch_folders ;;
    *) die "usage: root-watch.sh follow|check|record|send, as koala-watch's units run it, or root-watch.sh accept, as root" ;;
  esac
  case "$1" in
    follow) follow ;;
    check) check "$(date +%s)" ;;
    record) record "$(date +%s)" ;;
    send) send ;;
  esac
}

if [[ "${BASH_SOURCE[0]}" == "$0" ]]; then main "$@"; fi
