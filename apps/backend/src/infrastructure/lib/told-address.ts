import type { DeploymentMetadata } from '../../platform/index.js';

export type ToldApp = Pick<DeploymentMetadata, 'appType' | 'strategy'> & { namespace: string };

const NEXTCLOUD_TRUST = [
  'set -eu',
  'occ() { runuser -u www-data -- php /var/www/html/occ "$@"; }',
  'trusted=$(occ config:system:get trusted_domains)',
  'next=$(printf "%s\\n" "$trusted" | wc -l)',
  'for host in "$@"; do',
  '  if printf "%s\\n" "$trusted" | grep -qxF "$host"; then continue; fi',
  '  occ config:system:set trusted_domains "$next" --value="$host"',
  '  next=$((next + 1))',
  'done',
].join('\n');

const WORDPRESS_MOVE = [
  'define("WP_INSTALLING", true);',
  'require "/var/www/html/wp-load.php";',
  'foreach (["siteurl", "home"] as $kept) {',
  '  if (parse_url((string) get_option($kept), PHP_URL_HOST) === $argv[1]) update_option($kept, $argv[2]);',
  '}',
].join(' ');

const runInside = (app: ToldApp, name: string, command: string[]): string[] =>
  ['exec', '-n', app.namespace, `deployment/${name}`, '-c', name, '--', ...command];

export const nextcloudTrusts = (app: ToldApp, hosts: readonly string[]): string[] | undefined =>
  (app.appType === 'nextcloud' && app.strategy === 'native' ? runInside(app, 'nextcloud', ['sh', '-c', NEXTCLOUD_TRUST, 'trust', ...hosts]) : undefined);

export const wordpressMoved = (app: ToldApp, address: string): string[] | undefined =>
  (app.appType === 'wordpress' && app.strategy === 'native' ? runInside(app, 'wordpress', ['php', '-r', WORDPRESS_MOVE, `${app.namespace}.apps.local`, address]) : undefined);
