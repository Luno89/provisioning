import { Construct } from "constructs";
import { exposeApp } from "../lib/app-ingress.js";
import { bitnamiApp, type BitnamiAppConfig } from "../lib/bitnami-app.js";

export interface NextcloudConfig extends BitnamiAppConfig {
  readonly adminPassword?: string;
  readonly dbPassword?: string;
  readonly dbRootPassword?: string;
}

const signInValues = (config: NextcloudConfig) => [
  ...(config.adminPassword ? [
    { name: "nextcloudUsername", value: "admin" },
    { name: "nextcloudPassword", value: config.adminPassword },
    { name: "nextcloudHost", value: "nextcloud" },
  ] : []),
  ...(config.dbPassword ? [{ name: "mariadb.auth.password", value: config.dbPassword }] : []),
  ...(config.dbRootPassword ? [{ name: "mariadb.auth.rootPassword", value: config.dbRootPassword }] : []),
];

export class NextcloudApp extends Construct {
  constructor(scope: Construct, id: string, config: NextcloudConfig = {}) {
    super(scope, id);
    const ns = bitnamiApp(this, {
      name: "nextcloud",
      tag: "30.0.5-debian-12-r1",
      chart: "oci://registry-1.docker.io/bitnamicharts/nextcloud",
      signIn: signInValues(config),
    }, config);
    exposeApp(this, { namespace: ns, serviceName: "nextcloud", servicePort: 80, hostname: `${config.namespace || "nextcloud"}.apps.local` });
  }
}
