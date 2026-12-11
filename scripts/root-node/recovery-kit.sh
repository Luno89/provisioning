#!/usr/bin/env bash

kit_lines() {
  node -e '
    const [file, part] = process.argv.slice(1);
    let kit;
    try { kit = JSON.parse(require("fs").readFileSync(file, "utf8")); } catch (err) { console.error(`${file} cannot be read as a recovery kit: ${err.message}`); process.exit(1); }
    if (kit.format !== "koala-recovery-kit" || kit.version !== 1) { console.error(`${file} is not a Koala recovery kit this restore reads (koala-recovery-kit, version 1)`); process.exit(1); }
    if (part === "domain") { console.log(kit.domain); process.exit(0); }
    const values = kit[part];
    if (!values || typeof values !== "object") { console.error(`${file} holds no ${part} settings; it was made while root had none`); process.exit(1); }
    for (const [name, value] of Object.entries(values)) {
      if (!/^[A-Z][A-Z0-9_]*$/.test(name) || typeof value !== "string" || /[\r\n]/.test(value)) { console.error(`${file} holds a ${part} setting that is not NAME=one line`); process.exit(1); }
      console.log(`${name}=${value}`);
    }
  ' "$1" "$2"
}

kit_domain() {
  kit_lines "$1" domain
}

kit_backup_env() {
  local kit="$1" target="$2" lines
  lines="$(kit_lines "$kit" backup)" || return 1
  install -d -m 700 "$(dirname "$target")"
  install -m 600 /dev/null "${target}.next"
  printf '%s\n' "$lines" > "${target}.next"
  mv -f "${target}.next" "$target"
}

kit_differs() {
  local kit="$1" env="$2" lines line name value differ=""
  lines="$(kit_lines "$kit" settings)" || return 1
  while IFS= read -r line; do
    name="${line%%=*}"
    value="${line#*=}"
    [ "$(grep "^${name}=" "$env" 2>/dev/null | tail -1 | cut -d= -f2-)" = "$value" ] || differ="${differ}${differ:+ }${name}"
  done <<< "$lines"
  [ -z "$differ" ] && return 0
  echo "$differ"
  return 1
}
