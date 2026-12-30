const SILO = { repository: "docker.io/pgsty/silo", tag: "RELEASE.2026-12-16T00-00-00Z@sha256:e4c99e238f95c277084ff4ea3d1767cda5cd53739d1405d86f5bb6cfa5022d8f", pullPolicy: "IfNotPresent" } as const;

export const LOKI_STORE = {
  secret: "loki-store",
  statefulSet: "loki-minio",
  image: `${SILO.repository}:${SILO.tag}`,
  retiredUser: "logs-user",
} as const;

const STORE_ENV = { user: "LOKI_STORE_USER", password: "LOKI_STORE_PASSWORD" } as const;

const fromStoreSecret = (name: string, key: "rootUser" | "rootPassword") => ({ name, valueFrom: { secretKeyRef: { name: LOKI_STORE.secret, key } } });

const RETIRE_PUBLISHED_USER = [
  `admin user info myminio ${LOKI_STORE.retiredUser} --json > /tmp/retired-user || true`,
  `case "$(cat /tmp/retired-user)" in *'"accessKey":"${LOKI_STORE.retiredUser}"'*) runCommand admin user remove myminio ${LOKI_STORE.retiredUser} ;; *XMinioAdminNoSuchUser*) ;; *) cat /tmp/retired-user; exit 1 ;; esac`,
].join("\n");

export const LOKI_VALUES = {
  deploymentMode: "SingleBinary",
  loki: {
    auth_enabled: false,
    analytics: { reporting_enabled: false },
    commonConfig: {
      replication_factor: 1,
    },
    schemaConfig: {
      configs: [
        {
          from: "2024-04-01",
          store: "tsdb",
          object_store: "s3",
          schema: "v13",
          index: {
            prefix: "loki_index_",
            period: "24h",
          },
        },
      ],
    },
    ingester: {
      chunk_encoding: "snappy",
    },
    querier: {
      max_concurrent: 2,
    },
  },
  singleBinary: {
    replicas: 1,
    resources: {
      requests: { cpu: "250m", memory: "256Mi" },
      limits: { cpu: "1", memory: "1Gi" },
    },
    extraArgs: ["-config.expand-env=true"],
    extraEnv: [fromStoreSecret(STORE_ENV.user, "rootUser"), fromStoreSecret(STORE_ENV.password, "rootPassword")],
  },
  resultsCache: {
    allocatedMemory: 128,
  },
  chunksCache: {
    allocatedMemory: 256,
  },
  backend: { replicas: 0 },
  read: { replicas: 0 },
  write: { replicas: 0 },
  ingester: { replicas: 0 },
  querier: { replicas: 0 },
  queryFrontend: { replicas: 0 },
  queryScheduler: { replicas: 0 },
  distributor: { replicas: 0 },
  compactor: { replicas: 0 },
  indexGateway: { replicas: 0 },
  bloomCompactor: { replicas: 0 },
  bloomGateway: { replicas: 0 },
  minio: {
    enabled: true,
    image: SILO,
    mcImage: SILO,
    existingSecret: LOKI_STORE.secret,
    rootUser: `\${${STORE_ENV.user}}`,
    rootPassword: `\${${STORE_ENV.password}}`,
    users: [],
    customCommands: [{ command: RETIRE_PUBLISHED_USER }],
  },
  test: {
    enabled: false,
  },
};

const allow = (from: Record<string, string>[]) => ({ from: from.map((matchLabels) => ({ podSelector: { matchLabels } })) });

export const LOGGING_NETWORK_POLICIES = {
  "loki-netpol": {
    metadata: { name: "loki-restrict-ingress", namespace: "monitoring" },
    spec: {
      podSelector: { matchLabels: { "app.kubernetes.io/instance": "loki" } as Record<string, string> },
      policyTypes: ["Ingress"],
      ingress: [allow([
        { "app.kubernetes.io/instance": "loki" },
        { "app.kubernetes.io/name": "grafana" },
        { "app.kubernetes.io/name": "promtail" },
      ])],
    },
  },
  "loki-store-netpol": {
    metadata: { name: "loki-store-restrict-ingress", namespace: "monitoring" },
    spec: {
      podSelector: { matchLabels: { app: "minio", release: "loki" } as Record<string, string> },
      policyTypes: ["Ingress"],
      ingress: [allow([
        { "app.kubernetes.io/instance": "loki", "app.kubernetes.io/component": "single-binary" },
        { app: "minio-job", release: "loki" },
        { app: "minio", release: "loki" },
      ])],
    },
  },
};

export const PROMTAIL_VALUES = {
  podSecurityContext: { runAsUser: 0, runAsGroup: 0, seLinuxOptions: { type: "spc_t" } },
  resources: {
    requests: { cpu: "50m", memory: "64Mi" },
    limits: { cpu: "200m", memory: "128Mi" },
  },
};
