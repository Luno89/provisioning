import { NEXTCLOUD_ROOT, USER_OIDC_IN_IMAGE, USER_OIDC_MARKER_IN_IMAGE } from 'cdktf-infra/nextcloud-images';

export const NEXTCLOUD_PROVIDER = 'koala';

export const NEXTCLOUD_OCC = ['runuser', '-u', 'www-data', '--', 'php', `${NEXTCLOUD_ROOT}/occ`] as const;

const ANSWERED_AS_ASKED = [
  '$asked = strtolower($_SERVER["HTTP_HOST"] ?? "");',
  '$CONFIG = [',
  '  "overwriteprotocol" => $koala["at"][$asked] ?? $koala["at"][$koala["main"]],',
  '  "overwritehost" => in_array($asked, $koala["inside"], true) ? $koala["main"] : "",',
  '];',
  '',
].join('\n');

const phpText = (text: string): string => JSON.stringify(text).replaceAll('$', '\\$');

const ADDRESSES = [
  '$at = [];',
  'foreach (explode(" ", getenv("KOALA_APP_HOSTS")) as $origin) { [$scheme, $host] = explode("://", $origin); $at[$host] = $scheme; }',
  '$inside = explode(" ", getenv("NEXTCLOUD_TRUSTED_DOMAINS"));',
  '$koala = var_export(["main" => array_key_first($at), "at" => $at, "inside" => $inside], true);',
  `$file = "${NEXTCLOUD_ROOT}/config/koala.config.php";`,
  `if (file_put_contents("$file.new", ${phpText('<?php\n$koala = ')} . $koala . ${phpText(`;\n${ANSWERED_AS_ASKED}`)}) === false || !rename("$file.new", $file)) { fwrite(STDERR, "the addresses Nextcloud answers at could not be written to $file"); exit(1); }`,
  'echo json_encode(array_values(array_unique([...array_keys($at), ...$inside])));',
].join('\n');

export const NEXTCLOUD_SIGN_IN_SET_UP = [
  'set -eu',
  `apps=${NEXTCLOUD_ROOT}/custom_apps`,
  'placed="$apps/.koala-user_oidc.sha256"',
  `if ! cmp -s "${USER_OIDC_MARKER_IN_IMAGE}" "$placed"; then`,
  '  rm -rf "$apps/user_oidc"',
  `  cp -a "${USER_OIDC_IN_IMAGE}" "$apps/user_oidc"`,
  '  chown -R www-data:www-data "$apps/user_oidc"',
  `  cp "${USER_OIDC_MARKER_IN_IMAGE}" "$placed"`,
  'fi',
  `occ() { ${NEXTCLOUD_OCC.join(' ')} "$@"; }`,
  'occ app:enable user_oidc',
  `occ user_oidc:provider ${NEXTCLOUD_PROVIDER} --clientid="$KOALA_OIDC_CLIENT_ID" --clientsecret-env=KOALA_OIDC_CLIENT_SECRET --discoveryuri="$KOALA_OIDC_DISCOVERY_URL" --scope="openid email profile" --unique-uid=0 --group-provisioning=1 --mapping-groups=groups --group-whitelist-regex='/^admin$/'`,
  'occ config:app:set user_oidc allow_multiple_user_backends --type=string --lazy --value=0',
  `trusted=$(runuser -u www-data -- php -r '${ADDRESSES}')`,
  'occ config:system:set trusted_domains --type=json --value="$trusted"',
  'occ config:system:set overwrite.cli.url --value="$KOALA_APP_URL"',
  'case " $KOALA_APP_HOSTS" in *" http://"*) insecure=true ;; *) insecure=false ;; esac',
  'occ config:app:set user_oidc allow_insecure_http --type=boolean --lazy --value="$insecure"',
  'case "$KOALA_OIDC_ISSUER" in http://*) lab=true ;; *) lab=false ;; esac',
  'occ config:system:set allow_local_remote_servers --type=boolean --value="$lab"',
].join('\n');
