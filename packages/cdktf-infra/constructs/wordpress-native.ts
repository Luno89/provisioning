import { Construct, Namespace, appDeployment, mariadb, type DeploymentSpecTemplateSpec, Service, Secret, PersistentVolumeClaim, type VpnConfig, defaultServiceType, exposeApp } from "../lib/native-app.js";
import { NATIVE_VOLUMES } from "../lib/volume-sizes.js";

export interface WordPressNativeConfig extends VpnConfig {
  readonly namespace?: string;
  readonly webRepo?: string;
  readonly webTag?: string;
  readonly dbRepo?: string;
  readonly dbTag?: string;
  readonly dbStorage?: string;
  readonly webStorage?: string;
  readonly serviceType?: string;
}

export class WordPressNativeApp extends Construct {
  constructor(scope: Construct, id: string, config: WordPressNativeConfig = {}) {
    super(scope, id);

    const namespaceName = config.namespace || "wordpress-native";
    const webImage = `${config.webRepo || "library/wordpress"}:${config.webTag || "6.7-apache"}`;
    const dbImage = `${config.dbRepo || "library/mariadb"}:${config.dbTag || "11.4"}`;
    const dbSize = config.dbStorage || NATIVE_VOLUMES.wordpress.db.size;

    const serviceType = config.serviceType || defaultServiceType();

    const ns = new Namespace(this, "ns", {
      metadata: {
        name: namespaceName,
      },
    });

    const dbSecret = new Secret(this, "db-secret", {
      metadata: {
        name: "wordpress-db-credentials",
        namespace: ns.metadata.name,
      },
      data: {
        "mysql-root-password": Buffer.from("wordpress_root_password").toString("base64"),
        "mysql-password": Buffer.from("wordpress_secure_password").toString("base64"),
      },
    });

    mariadb(this, { name: "wordpress", id, namespace: ns.metadata.name, image: dbImage, claim: NATIVE_VOLUMES.wordpress.db.claim, storage: dbSize, secretName: dbSecret.metadata.name });

    const webPvc = new PersistentVolumeClaim(this, "web-pvc", {
      metadata: { name: NATIVE_VOLUMES.wordpress.web.claim, namespace: ns.metadata.name },
      waitUntilBound: false,
      spec: {
        accessModes: ["ReadWriteOnce"],
        resources: { requests: { storage: config.webStorage || NATIVE_VOLUMES.wordpress.web.size } },
      },
    });

    const podSpec: DeploymentSpecTemplateSpec = {
      container: [
        {
          name: "wordpress",
          image: webImage,
          resources: { requests: { memory: "256Mi", cpu: "100m" } },
          env: [
            { name: "WORDPRESS_DB_HOST", value: "wordpress-db-svc" },
            { name: "WORDPRESS_DB_USER", value: "wordpress" },
            {
              name: "WORDPRESS_DB_PASSWORD",
              valueFrom: {
                secretKeyRef: {
                  name: dbSecret.metadata.name,
                  key: "mysql-password",
                },
              },
            },
            { name: "WORDPRESS_DB_NAME", value: "wordpress" },
          ],
          port: [{ containerPort: 80 }],
          volumeMount: [{ name: "web-data", mountPath: "/var/www/html" }],
        },
      ],
      volume: [{ name: "web-data", persistentVolumeClaim: { claimName: webPvc.metadata.name } }],
    };

    appDeployment(this, "web-deployment", { name: "wordpress", namespace: ns.metadata.name, label: `wordpress-web-${id}`, pod: podSpec, vpn: config });

    new Service(this, "web-service", {
      metadata: {
        name: "wordpress",
        namespace: ns.metadata.name,
      },
      spec: {
        type: serviceType,
        selector: { app: `wordpress-web-${id}` },
        port: [{ port: 80, targetPort: "80" }],
      },
    });

    exposeApp(this, {
      namespace: ns,
      serviceName: "wordpress",
      servicePort: 80,
    });
  }
}
