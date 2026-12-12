dev_logs_dir() {
  echo "$1/tests/.dev/logs"
}

dev_logs() {
  local dir
  dir="$(dev_logs_dir "$1")"
  mkdir -p "$dir"
  echo "$dir"
}

dev_logs_clear() {
  rm -rf "$(dev_logs_dir "$1")"
}
