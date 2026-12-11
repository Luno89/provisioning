#!/usr/bin/env bash

BACKUP_ENV=/etc/koala/backup.env
BACKUP_KEYS="BACKUP_REPOSITORY BACKUP_PASSWORD AWS_ACCESS_KEY_ID AWS_SECRET_ACCESS_KEY"

backup_setting() {
  local value="${!1:-}"
  if [ -n "$value" ]; then
    echo "$value"
  elif [ -f "$BACKUP_ENV" ]; then
    grep "^$1=" "$BACKUP_ENV" | tail -1 | cut -d= -f2- || true
  fi
}

backups_on() {
  [ -n "$(backup_setting BACKUP_REPOSITORY)" ]
}

backup_settings_apart() {
  local file="$1" key held=""
  for key in $BACKUP_KEYS; do
    if grep -q "^${key}=" "$file" 2>/dev/null; then held="${held}${held:+, }${key}"; fi
  done
  [ -z "$held" ] && return 0
  echo "${file} holds ${held}, and every backup holds ${file}: move them to ${BACKUP_ENV}, root's alone and never backed up, so the password is not inside what it encrypts" >&2
  return 1
}

strip_backup_settings() {
  local file="$1" key
  for key in $BACKUP_KEYS; do sed -i "/^${key}=/d" "$file"; done
}
