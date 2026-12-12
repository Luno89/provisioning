setup() {
  load ../../testing/unit
  KOALA_ETC="$BATS_TEST_TMPDIR/etc"
  under_test "$BATS_TEST_DIRNAME/../firewall.sh"
  HELD="$BATS_TEST_TMPDIR/held"
  CHANGES="$BATS_TEST_TMPDIR/changes"
  : > "$HELD"
  id() { echo 0; }
  systemctl() { :; }
  firewall-cmd() {
    local where="" asked=""
    for arg in "$@"; do
      case "$arg" in
        --permanent) ;;
        --zone=*|--policy=*) where="$arg" ;;
        *) asked="$arg" ;;
      esac
    done
    case "$asked" in
      --get-zones) grep '^zone ' "$HELD" | cut -d' ' -f2 | paste -sd' ' - ;;
      --get-policies) grep '^policy ' "$HELD" | cut -d' ' -f2 | paste -sd' ' - ;;
      --get-default-zone) echo public ;;
      --new-zone=*) echo "zone ${asked#--new-zone=}" >> "$HELD"; echo "$asked" >> "$CHANGES" ;;
      --new-policy=*) echo "policy ${asked#--new-policy=}" >> "$HELD"; echo "$asked" >> "$CHANGES" ;;
      --query-*) grep -qxF -- "$where ${asked#--query-}" "$HELD" ;;
      --add-*) echo "$where ${asked#--add-}" >> "$HELD"; echo "$where $asked" >> "$CHANGES" ;;
      --remove-*) grep -vxF -- "$where ${asked#--remove-}" "$HELD" > "$HELD.next" || true; mv "$HELD.next" "$HELD"; echo "$where $asked" >> "$CHANGES" ;;
      --reload) ;;
    esac
  }
}

@test "only root changes the firewall, and only with firewalld there" {
  id() { echo 1000; }
  run main
  assert_failure
  assert_output --partial "Run as root: this changes the firewall."
}

@test "from outside only SSH and HTTPS answer, and the cluster's pods reach only the API, the kubelet and the node's metrics" {
  run main
  assert_success
  assert_output --partial "firewalld: only 22 and 443 are reachable from outside"
  run grep '^--zone=public' "$HELD"
  assert_output "--zone=public service=ssh
--zone=public service=https
--zone=public rich-rule=rule family=\"ipv4\" source address=\"10.42.0.0/16\" port port=\"6443\" protocol=\"tcp\" accept
--zone=public rich-rule=rule family=\"ipv4\" source address=\"10.42.0.0/16\" port port=\"9100\" protocol=\"tcp\" accept
--zone=public rich-rule=rule family=\"ipv4\" source address=\"10.42.0.0/16\" port port=\"10250\" protocol=\"tcp\" accept"
}

@test "the mesh reaches SSH and the registry, and the mesh reaches the cluster's pods" {
  run main
  run grep -E '^(--zone=koala-mesh|--policy=koala-mesh-pods)' "$HELD"
  assert_output "--zone=koala-mesh interface=tailscale0
--zone=koala-mesh service=ssh
--zone=koala-mesh port=5001/tcp
--policy=koala-mesh-pods ingress-zone=koala-mesh
--policy=koala-mesh-pods egress-zone=public
--policy=koala-mesh-pods rich-rule=rule family=\"ipv4\" destination address=\"10.42.0.0/16\" accept"
}

@test "HTTP and cockpit, open on a fresh AlmaLinux, are closed" {
  printf -- '--zone=public service=http\n--zone=public service=cockpit\n' >> "$HELD"
  run main
  run grep -c -E 'service=(http|cockpit)$' "$HELD"
  assert_output 0
}

@test "once SSH was moved to the mesh, a rerun keeps it closed to the internet" {
  mkdir -p "$KOALA_ETC"
  date > "$KOALA_ETC/ssh-over-mesh"
  printf -- '--zone=public service=ssh\n' >> "$HELD"
  run main
  assert_success
  assert_output --partial "firewalld: only 443 is reachable from outside, SSH only over the mesh"
  run grep -c -x -- '--zone=public service=ssh' "$HELD"
  assert_output 0
}

@test "a second run changes nothing" {
  run main
  assert_success
  : > "$CHANGES"
  run main
  assert_success
  run cat "$CHANGES"
  assert_output ''
}
