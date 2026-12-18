docker_as_person() {
    local script="$1"; shift
    case "${DOCKER_HOST:-}" in
        *podman*)
            echo "DOCKER_HOST is ${DOCKER_HOST}, which is podman; Koala runs on Docker Engine. Run: unset DOCKER_HOST; systemctl --user unset-environment DOCKER_HOST"
            exit 1 ;;
    esac
    docker info >/dev/null 2>&1 && return 0
    if [ "$(uname -s)" = "Linux" ] && id -nG "$(id -un)" | tr ' ' '\n' | grep -qx docker && [ -z "${KOALA_IN_DOCKER_GROUP:-}" ]; then
        exec sg docker -c "KOALA_IN_DOCKER_GROUP=1 $(printf '%q ' bash "$script" "$@")"
    fi
    echo "Docker is not running or not yours to use. On Linux: sudo bash scripts/setup-root.sh"
    exit 1
}
