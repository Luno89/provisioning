export const NEXTCLOUD_IMAGE = "ghcr.io/luno89/nowrinkles/nextcloud:35.0.3-fa2867d2750c@sha256:f1e7b36376ecf5cfc15b6eaed8b2f84c9cf47e33f31ff9bc4d10cc38a32ce954";
export const NEXTCLOUD_DATABASE_IMAGE = "docker.io/library/mariadb:11.4.13@sha256:a8992b5e5404d11e03c54a31d0c1bdea3fd116d283aa6d1a627551f29045309b";

export const USER_OIDC_IN_IMAGE = "/usr/src/koala/user_oidc";
export const USER_OIDC_MARKER_IN_IMAGE = "/usr/src/koala/user_oidc.sha256";

export const NEXTCLOUD_ADMIN = "admin";
export const NEXTCLOUD_DATABASE = "nextcloud";
export const NEXTCLOUD_PORT = 80;
export const NEXTCLOUD_ROOT = "/var/www/html";

export const nextcloudEnv = (databaseHost: string, trustedDomains: readonly string[]): Readonly<Record<string, string>> => ({
  MYSQL_HOST: databaseHost,
  MYSQL_USER: NEXTCLOUD_DATABASE,
  MYSQL_DATABASE: NEXTCLOUD_DATABASE,
  NEXTCLOUD_ADMIN_USER: NEXTCLOUD_ADMIN,
  NEXTCLOUD_TRUSTED_DOMAINS: trustedDomains.join(" "),
});
