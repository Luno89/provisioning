import { randomBytes } from "node:crypto";
import { Construct, Namespace, appDeployment, mariadb, type DeploymentSpecTemplateSpec, Service, Secret, PersistentVolumeClaim, type VpnConfig, defaultServiceType, exposeApp } from "../lib/native-app.js";
import { NEXTCLOUD_DATABASE, NEXTCLOUD_DATABASE_IMAGE, NEXTCLOUD_IMAGE, NEXTCLOUD_PORT, NEXTCLOUD_ROOT, nextcloudEnv } from "../lib/nextcloud-images.js";
import { SignIn, type SignInBundle } from "../lib/sign-in.js";

export interface NextcloudNativeConfig extends VpnConfig {
  readonly namespace?: string;
  readonly dbStorage?: string;
  readonly webStorage?: string;
  readonly serviceType?: string;
  readonly adminPassword?: string;
  readonly dbPassword?: string;
  readonly dbRootPassword?: string;
  readonly signIn?: SignInBundle;
}

export const NEXTCLOUD_TRUSTED_HOST = "nextcloud";

export class NextcloudNativeApp extends Construct {
  constructor(scope: Construct, id: string, config: NextcloudNativeConfig = {}) {
    super(scope, id);

    const namespaceName = config.namespace || "nextcloud-native";
    const dbSize = config.dbStorage || "2Gi";
    const webSize = config.webStorage || "10Gi";
    const adminPassword = config.adminPassword || randomBytes(24).toString("hex");
    const dbPassword = config.dbPassword || randomBytes(24).toString("hex");
    const dbRootPassword = config.dbRootPassword || randomBytes(24).toString("hex");

    const serviceType = config.serviceType || defaultServiceType();

    const ns = new Namespace(this, "ns", {
      metadata: {
        name: namespaceName,
      },
    });

    const dbSecret = new Secret(this, "db-secret", {
      metadata: {
        name: "nextcloud-db-credentials",
        namespace: ns.metadata.name,
      },
      data: {
        "mysql-root-password": dbRootPassword,
        "mysql-password": dbPassword,
        "admin-password": adminPassword,
      },
    });

    const webPvc = new PersistentVolumeClaim(this, "web-pvc", {
      metadata: {
        name: "nextcloud-web-pvc",
        namespace: ns.metadata.name,
      },
      waitUntilBound: false,
      spec: {
        accessModes: ["ReadWriteOnce"],
        resources: { requests: { storage: webSize } },
      },
    });

    mariadb(this, { name: NEXTCLOUD_DATABASE, id, namespace: ns.metadata.name, image: NEXTCLOUD_DATABASE_IMAGE, storage: dbSize, secretName: dbSecret.metadata.name });

    const fromSecret = (key: string) => ({ secretKeyRef: { name: dbSecret.metadata.name, key } });
    const trusted = [NEXTCLOUD_TRUSTED_HOST, "localhost", `${namespaceName}.apps.local`];
    const podSpec: DeploymentSpecTemplateSpec = {
      container: [
        {
          name: "nextcloud",
          image: NEXTCLOUD_IMAGE,
          resources: { requests: { memory: "512Mi", cpu: "100m" } },
          env: [
            ...Object.entries(nextcloudEnv(`${NEXTCLOUD_DATABASE}-db-svc`, trusted)).map(([name, value]) => ({ name, value })),
            { name: "MYSQL_PASSWORD", valueFrom: fromSecret("mysql-password") },
            { name: "NEXTCLOUD_ADMIN_PASSWORD", valueFrom: fromSecret("admin-password") },
          ],
          port: [{ containerPort: NEXTCLOUD_PORT }],
          volumeMount: [{ name: "web-data", mountPath: NEXTCLOUD_ROOT }],
        },
      ],
      volume: [{ name: "web-data", persistentVolumeClaim: { claimName: webPvc.metadata.name } }],
    };

    SignIn.apply(this, ns.metadata.name, podSpec, config.signIn, "nextcloud");

    appDeployment(this, "web-deployment", { name: "nextcloud", namespace: ns.metadata.name, label: `nextcloud-web-${id}`, pod: podSpec, vpn: config });

    new Service(this, "web-service", {
      metadata: {
        name: "nextcloud",
        namespace: ns.metadata.name,
      },
      spec: {
        type: serviceType,
        selector: { app: `nextcloud-web-${id}` },
        port: [{ port: NEXTCLOUD_PORT, targetPort: String(NEXTCLOUD_PORT) }],
      },
    });

    exposeApp(this, {
      namespace: ns,
      serviceName: "nextcloud",
      servicePort: NEXTCLOUD_PORT,
      hostname: `${namespaceName}.apps.local`,
    });
  }
}
