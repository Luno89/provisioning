const MODULE_FOLDERS: Readonly<Record<string, readonly string[]>> = {
  odoo: ['/mnt/extra-addons'],
  wordpress: ['/opt/bitnami/wordpress/wp-content/plugins', '/var/www/html/wp-content/plugins', '/usr/src/wordpress/wp-content/plugins'],
  nextcloud: ['/opt/bitnami/nextcloud/custom_apps', '/var/www/html/custom_apps', '/var/www/html/apps'],
  audiobookshelf: ['/metadata/plugins'],
  prometheus: ['/etc/prometheus/plugins'],
  traefik: ['/plugins-local'],
  jellyfin: ['/config/plugins', '/usr/lib/jellyfin/plugins'],
  plex: ['/config/Library/Application Support/Plex Media Server/Plug-ins'],
  navidrome: ['/data/plugins'],
  kavita: ['/kavita/config/plugins'],
  papra: ['/data/plugins'],
  homeassistant: ['/config/custom_components'],
};

export const moduleFoldersOf = (appType: string): readonly string[] | undefined => {
  const type = appType.toLowerCase();
  return Object.hasOwn(MODULE_FOLDERS, type) ? MODULE_FOLDERS[type] : undefined;
};

export class AppTakesNoModules extends Error {
  readonly status = 400;
}
