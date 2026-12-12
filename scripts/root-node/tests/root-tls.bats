setup() {
  load ../../testing/unit
  under_test "$BATS_TEST_DIRNAME/../root-tls.sh"
  file="$BATS_TEST_TMPDIR/.env"
}

@test "an older root's ROOT_TLS means the settings that replaced it" {
  settings_meant internal
  assert_equal "${wanted[*]}" CERTIFICATES=internal
  settings_meant cloudflare
  assert_equal "${wanted[*]}" "CERTIFICATES=acme DOMAIN_DNS=cloudflare INGRESS_DNS=cloudflare"
  settings_meant ''
  assert_equal "${#wanted[@]}" 0
}

@test "a ROOT_TLS no release read is refused, saying what to set, and the file is left alone" {
  printf 'ROOT_TLS=letsencrypt\n' > "$file"
  run rename_root_tls
  assert_failure
  assert_output --partial "ROOT_TLS in ${file} is letsencrypt, which no release of Koala read (it was internal or cloudflare)."
  assert_output --partial "Nothing was changed."
  run cat "$file"
  assert_output 'ROOT_TLS=letsencrypt'
}

@test "ROOT_TLS becomes the settings it meant, keeping one already set, and is gone" {
  printf 'DOMAIN=nowrinkles.dev\nROOT_TLS=cloudflare\nDOMAIN_DNS=porkbun' > "$file"
  run rename_root_tls
  assert_success
  assert_output "ROOT_TLS=cloudflare in ${file} is now CERTIFICATES=acme INGRESS_DNS=cloudflare"
  run cat "$file"
  assert_output $'DOMAIN=nowrinkles.dev\nDOMAIN_DNS=porkbun\nCERTIFICATES=acme\nINGRESS_DNS=cloudflare'
}

@test "ROOT_TLS whose meaning is already set is only removed" {
  printf 'ROOT_TLS=internal\nCERTIFICATES=internal\n' > "$file"
  run rename_root_tls
  assert_output "ROOT_TLS=internal in ${file} is gone; the settings beside it already said the same or more"
  run cat "$file"
  assert_output 'CERTIFICATES=internal'
}

@test "run on a file without ROOT_TLS, or with no file, it changes nothing and says nothing" {
  run main "$BATS_TEST_TMPDIR/none"
  assert_success
  assert_output ''
  printf 'CERTIFICATES=acme\n' > "$file"
  run main "$file"
  assert_success
  assert_output ''
  run cat "$file"
  assert_output 'CERTIFICATES=acme'
}

@test "run without a file it says how it is used" {
  run main
  assert_failure
  assert_output --partial "usage: root-tls.sh <root env file>"
}
