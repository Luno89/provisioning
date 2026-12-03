remount_data_users() {
  local data="${1%/}" id
  for id in $(docker ps -q); do
    if docker inspect -f '{{range .Mounts}}{{.Source}}{{"\n"}}{{end}}' "$id" | grep -q -e "^${data}/" -e "^${data}\$"; then
      docker restart "$id" >/dev/null
    fi
  done
}
