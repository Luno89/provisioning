export const IMMICH_SERVER_IMAGE = "ghcr.io/immich-app/immich-server:v3.4.2@sha256:fc880c1bf665b4aab1e74c15e56ab871225989cd546536e6b77e771869af06bd";
export const IMMICH_DATABASE_IMAGE = "ghcr.io/immich-app/postgres:14-vectorchord0.4.3-pgvectors0.2.0@sha256:bcf63357191b76a916ae5eb93464d65c07511da41e3bf7a8416db519b40b1c23";
export const IMMICH_CACHE_IMAGE = "docker.io/valkey/valkey:9.1.2@sha256:418652cfb58ef879d4978c33553735d7147016032d5aefaa14c828e611eb9dfd";

export const IMMICH_ML_CPU_IMAGE = "ghcr.io/immich-app/immich-machine-learning:v3.4.2@sha256:739405742a79bd7447227c553bb62ed5491aa36acf00bc667af7f9c93b6fae91";
export const IMMICH_ML_CUDA_IMAGE = "ghcr.io/immich-app/immich-machine-learning:v3.4.2-cuda@sha256:0a8aeaeb6771da78c4f54bc00b429b113267db50aa121aa6e30f78ef86a31e33";
export const IMMICH_ML_ROCM_IMAGE = "ghcr.io/immich-app/immich-machine-learning:v3.4.2-rocm@sha256:d6910817cb774b1211b2475eb5844af783386eaed00106dea1f0fee9d6184042";

export type ImmichGpu = "none" | "nvidia" | "amd";

export const IMMICH_ML_IMAGES: Readonly<Record<ImmichGpu, string>> = {
  none: IMMICH_ML_CPU_IMAGE,
  nvidia: IMMICH_ML_CUDA_IMAGE,
  amd: IMMICH_ML_ROCM_IMAGE,
};

export const IMMICH_GPUS: readonly ImmichGpu[] = ["none", "nvidia", "amd"];

export const IMMICH_DATABASE_PORT = 5432;
export const IMMICH_ML_NAME = "immich-machine-learning";
export const IMMICH_ML_PORT = 3003;
export const IMMICH_ML_CACHE_PATH = "/cache";
export const IMMICH_VIDEO_GROUP = 44;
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

export const immichServerEnv = (databasePort: number = IMMICH_DATABASE_PORT, cachePort: number = IMMICH_CACHE_PORT, mlUrl = `http://${IMMICH_ML_NAME}:${IMMICH_ML_PORT}`): Readonly<Record<string, string>> => ({
  DB_HOSTNAME: "127.0.0.1",
  DB_PORT: String(databasePort),
  DB_USERNAME: "postgres",
  DB_DATABASE_NAME: "immich",
  REDIS_HOSTNAME: "127.0.0.1",
  REDIS_PORT: String(cachePort),
  IMMICH_MACHINE_LEARNING_URL: mlUrl,
});

export const immichMlEnv = (port: number = IMMICH_ML_PORT, host = "0.0.0.0"): Readonly<Record<string, string>> => ({
  IMMICH_HOST: host,
  IMMICH_PORT: String(port),
  MACHINE_LEARNING_CACHE_FOLDER: IMMICH_ML_CACHE_PATH,
  MACHINE_LEARNING_MODEL_REVISION: "v2",
});
