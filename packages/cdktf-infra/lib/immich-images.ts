export const IMMICH_SERVER_IMAGE = "ghcr.io/immich-app/immich-server:v3.4.2@sha256:fc880c1bf665b4aab1e74c15e56ab871225989cd546536e6b77e771869af06bd";
export const IMMICH_DATABASE_IMAGE = "ghcr.io/immich-app/postgres:14-vectorchord0.4.3-pgvectors0.2.0@sha256:bcf63357191b76a916ae5eb93464d65c07511da41e3bf7a8416db519b40b1c23";
export const IMMICH_CACHE_IMAGE = "docker.io/valkey/valkey:9.1.2@sha256:418652cfb58ef879d4978c33553735d7147016032d5aefaa14c828e611eb9dfd";

export const IMMICH_DATABASE_PORT = 5432;
export const IMMICH_CACHE_PORT = 6379;
export const IMMICH_MEDIA_PATH = "/data";
export const IMMICH_DATABASE_PATH = "/var/lib/postgresql/data";

export const IMMICH_VOLUMES = {
  library: { claim: "immich-library-pvc", size: "10Gi" },
  db: { claim: "immich-database-pvc", size: "5Gi" },
} as const;

export const immichDatabaseEnv: Readonly<Record<string, string>> = {
  POSTGRES_USER: "postgres",
  POSTGRES_DB: "immich",
  POSTGRES_HOST_AUTH_METHOD: "trust",
  POSTGRES_INITDB_ARGS: "--data-checksums",
};

export const immichDatabaseCommand = (port: number = IMMICH_DATABASE_PORT): string[] =>
  ["postgres", "-c", "config_file=/etc/postgresql/postgresql.conf", "-c", "listen_addresses=127.0.0.1", "-c", `port=${port}`];

export const immichCacheCommand = (port: number = IMMICH_CACHE_PORT): string[] =>
  ["valkey-server", "--bind", "127.0.0.1", "--port", String(port)];

export const immichServerEnv = (databasePort: number = IMMICH_DATABASE_PORT, cachePort: number = IMMICH_CACHE_PORT): Readonly<Record<string, string>> => ({
  DB_HOSTNAME: "127.0.0.1",
  DB_PORT: String(databasePort),
  DB_USERNAME: "postgres",
  DB_DATABASE_NAME: "immich",
  REDIS_HOSTNAME: "127.0.0.1",
  REDIS_PORT: String(cachePort),
});
