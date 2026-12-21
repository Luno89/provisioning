import { Construct, Namespace, AppDeployment, appDeployment, type DeploymentSpecTemplateSpec, Service, Secret, PersistentVolumeClaim, type VpnConfig, defaultServiceType, exposeApp } from "../lib/native-app.js";
import { SignIn, type SignInBundle } from "../lib/sign-in.js";
import { ODOO_ADMIN_PASSWORD_ENV, ODOO_DATABASE_SETUP, ODOO_FILESTORE } from "../lib/odoo-database.js";
import { NATIVE_VOLUME_SIZES } from "../lib/volume-sizes.js";

export interface OdooNativeConfig extends VpnConfig {
  readonly namespace?: string;
  readonly dbStorage?: string;
  readonly enabledModules?: string;
  readonly gitRepoPath?: string;
  readonly serviceType?: string;
  readonly signIn?: SignInBundle;
  readonly dbPassword: string;
  readonly adminPassword: string;
}

export const ODOO_IMAGE = "ghcr.io/luno89/nowrinkles/odoo:20.0-84ec12a2b2f4@sha256:d4f8d483a2d849bbda8d82be77d520c9ddf3a179127f50f9aefa9f14f977f368";
export const ODOO_DB_IMAGE = "library/postgres:16.4@sha256:e62fbf9d3e2b49816a32c400ed2dba83e3b361e6833e624024309c35d334b412";

export class OdooNativeApp extends Construct {
  constructor(scope: Construct, id: string, config: OdooNativeConfig) {
    super(scope, id);

    const namespaceName = config.namespace || "odoo-native";
    const dbSize = config.dbStorage || NATIVE_VOLUME_SIZES.odoo.db;

    const serviceType = config.serviceType || defaultServiceType();

    const ns = new Namespace(this, "ns", {
      metadata: {
        name: namespaceName,
      },
    });

    if (!config.dbPassword) throw new Error("Odoo needs the Postgres password its deploy generated");
    if (!config.adminPassword) throw new Error("Odoo needs the administrator password its deploy generated");
    const pgSecret = new Secret(this, "pg-secret", {
      metadata: {
        name: "odoo-credentials",
        namespace: ns.metadata.name,
      },
      data: {
        "postgres-password": config.dbPassword,
        "admin-password": config.adminPassword,
      },
    });

    const pgPvc = new PersistentVolumeClaim(this, "pg-pvc", {
      metadata: {
        name: "odoo-pg-pvc",
        namespace: ns.metadata.name,
      },
      spec: {
        accessModes: ["ReadWriteOnce"],
        resources: {
          requests: {
            storage: dbSize,
          },
        },
      },
      waitUntilBound: false,
    });

    // PostgreSQL Deployment
    new AppDeployment(this, "pg-deployment", {
      waitForRollout: false,
      metadata: {
        name: "odoo-db",
        namespace: ns.metadata.name,
        labels: { app: `odoo-db-${id}` },
      },
      spec: {
        replicas: "1",
        selector: {
          matchLabels: { app: `odoo-db-${id}` },
        },
        template: {
          metadata: {
            labels: { app: `odoo-db-${id}` },
          },
          spec: {
            container: [
              {
                name: "postgres",
                image: ODOO_DB_IMAGE,
                resources: { requests: { memory: "256Mi", cpu: "100m" } },
                env: [
                  { name: "POSTGRES_USER", value: "odoo" },
                  {
                    name: "POSTGRES_PASSWORD",
                    valueFrom: {
                      secretKeyRef: {
                        name: pgSecret.metadata.name,
                        key: "postgres-password",
                      },
                    },
                  },
                  { name: "POSTGRES_DB", value: "postgres" },
                  { name: "PGDATA", value: "/var/lib/postgresql/data/pgdata" },
                ],
                port: [{ containerPort: 5432 }],
                volumeMount: [
                  {
                    name: "pg-data",
                    mountPath: "/var/lib/postgresql",
                  },
                ],
              },
            ],
            volume: [
              {
                name: "pg-data",
                persistentVolumeClaim: {
                  claimName: pgPvc.metadata.name,
                },
              },
            ],
          },
        },
      },
    });

    new Service(this, "pg-service", {
      metadata: {
        name: "db", 
        namespace: ns.metadata.name,
      },
      spec: {
        selector: { app: `odoo-db-${id}` },
        port: [{ port: 5432, targetPort: "5432" }],
      },
    });

    const filestorePvc = new PersistentVolumeClaim(this, "filestore-pvc", {
      metadata: {
        name: "odoo-filestore",
        namespace: ns.metadata.name,
      },
      spec: {
        accessModes: ["ReadWriteOnce"],
        resources: {
          requests: {
            storage: "2Gi",
          },
        },
      },
      waitUntilBound: false,
    });

    const databaseEnv = [
      { name: "PGHOST", value: "db" },
      { name: "PGPORT", value: "5432" },
      { name: "PGUSER", value: "odoo" },
      { name: "PGDATABASE", value: "odoo" },
      {
        name: "PGPASSWORD",
        valueFrom: {
          secretKeyRef: {
            name: pgSecret.metadata.name,
            key: "postgres-password",
          },
        },
      },
    ];
    const filestoreMount = [{ name: "filestore", mountPath: ODOO_FILESTORE }];

    const podSpec: DeploymentSpecTemplateSpec = {
      securityContext: { fsGroup: "101" },
      initContainer: [
        {
          name: "database",
          image: ODOO_IMAGE,
          imagePullPolicy: "IfNotPresent",
          command: [...ODOO_DATABASE_SETUP],
          resources: { requests: { memory: "512Mi", cpu: "100m" } },
          env: [
            ...databaseEnv,
            {
              name: ODOO_ADMIN_PASSWORD_ENV,
              valueFrom: {
                secretKeyRef: {
                  name: pgSecret.metadata.name,
                  key: "admin-password",
                },
              },
            },
          ],
          volumeMount: filestoreMount,
        },
      ],
      container: [
        {
          name: "odoo",
          image: ODOO_IMAGE,
          args: ["--database=odoo", "--db-filter=^odoo$", "--no-database-list", "--proxy-mode", "--http-interface=0.0.0.0"],
          resources: { requests: { memory: "512Mi", cpu: "100m" } },
          imagePullPolicy: "IfNotPresent",
          env: databaseEnv,
          volumeMount: filestoreMount,
          port: [{ containerPort: 8069 }],
        },
      ],
      volume: [
        {
          name: "filestore",
          persistentVolumeClaim: {
            claimName: filestorePvc.metadata.name,
          },
        },
      ],
    };

    SignIn.apply(this, ns.metadata.name, podSpec, config.signIn, "odoo");
    appDeployment(this, "odoo-deployment", { name: "odoo", namespace: ns.metadata.name, label: `odoo-${id}`, pod: podSpec, vpn: config });

    new Service(this, "odoo-service", {
      metadata: {
        name: "odoo",
        namespace: ns.metadata.name,
      },
      spec: {
        type: serviceType,
        selector: { app: `odoo-${id}` },
        port: [{ port: 8069, targetPort: "8069" }],
      },
    });

    exposeApp(this, {
      namespace: ns,
      serviceName: "odoo",
      servicePort: 8069,
      hostname: `${namespaceName}.apps.local`,
    });
  }
}
