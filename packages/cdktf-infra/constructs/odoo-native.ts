import { ConfigMap } from "../.gen/providers/kubernetes/config-map/index.js";
import { Construct, Namespace, AppDeployment, appDeployment, type DeploymentSpecTemplateSpec, Service, Secret, PersistentVolumeClaim, type VpnConfig, defaultServiceType, exposeApp } from "../lib/native-app.js";
import { KOALA_EDGE_AUTH_FILES, KOALA_EDGE_AUTH_SECRET_NAME, KOALA_EDGE_AUTH_TOKEN_KEY } from "../lib/koala-edge-auth.js";

export interface OdooNativeConfig extends VpnConfig {
  readonly namespace?: string;
  readonly dbStorage?: string;
  readonly enabledModules?: string;
  readonly gitRepoPath?: string;
  readonly serviceType?: string;
  readonly edgeAuthSecret?: string;
}

export const ODOO_IMAGE = "library/odoo:20.0@sha256:d6055b1c76fab523e9e441c8ce89d8392c634a18f28f604ad4b4d89c9dcff11b";
export const ODOO_DB_IMAGE = "library/postgres:16.4@sha256:e62fbf9d3e2b49816a32c400ed2dba83e3b361e6833e624024309c35d334b412";

export class OdooNativeApp extends Construct {
  constructor(scope: Construct, id: string, config: OdooNativeConfig = {}) {
    super(scope, id);

    const namespaceName = config.namespace || "odoo-native";
    const dbSize = config.dbStorage || "2Gi";

    const serviceType = config.serviceType || defaultServiceType();

    const ns = new Namespace(this, "ns", {
      metadata: {
        name: namespaceName,
      },
    });

    const pgSecret = new Secret(this, "pg-secret", {
      metadata: {
        name: "odoo-pg-credentials",
        namespace: ns.metadata.name,
      },
      data: {
        "postgres-password": Buffer.from("odoo_secure_password").toString("base64"),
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

    const edgeAuthAddon = new ConfigMap(this, "edge-auth-addon", {
      metadata: {
        name: "odoo-edge-auth-addon",
        namespace: ns.metadata.name,
      },
      data: KOALA_EDGE_AUTH_FILES,
    });

    if (config.edgeAuthSecret) {
      new Secret(this, "edge-auth-secret", {
        metadata: {
          name: KOALA_EDGE_AUTH_SECRET_NAME,
          namespace: ns.metadata.name,
        },
        data: {
          [KOALA_EDGE_AUTH_TOKEN_KEY]: config.edgeAuthSecret,
        },
        type: "Opaque",
      });
    }

    const podSpec: DeploymentSpecTemplateSpec = {
      container: [
        {
          name: "odoo",
          image: ODOO_IMAGE,
          args: ["--proxy-mode", "--load=base,web,koala_edge_auth"],
          resources: { requests: { memory: "512Mi", cpu: "100m" } },
          imagePullPolicy: "IfNotPresent",
          env: [
            { name: "HOST", value: "db" },
            { name: "USER", value: "odoo" },
            {
              name: "PASSWORD",
              valueFrom: {
                secretKeyRef: {
                  name: pgSecret.metadata.name,
                  key: "postgres-password",
                },
              },
            },
            {
              name: KOALA_EDGE_AUTH_TOKEN_KEY,
              valueFrom: {
                secretKeyRef: {
                  name: KOALA_EDGE_AUTH_SECRET_NAME,
                  key: KOALA_EDGE_AUTH_TOKEN_KEY,
                  optional: true,
                },
              },
            },
          ],
          port: [{ containerPort: 8069 }],
          volumeMount: [
            {
              name: "edge-auth-addon",
              mountPath: "/mnt/extra-addons/koala_edge_auth",
              readOnly: true,
            },
          ],
        },
      ],
      volume: [
        {
          name: "edge-auth-addon",
          configMap: {
            name: edgeAuthAddon.metadata.name,
          },
        },
      ],
    };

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
