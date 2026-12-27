import { Construct } from "constructs";
import { exposeApp } from "../lib/app-ingress.js";
import { bitnamiApp, type BitnamiAppConfig } from "../lib/bitnami-app.js";

export type WordPressConfig = BitnamiAppConfig;

export class WordPressApp extends Construct {
  constructor(scope: Construct, id: string, config: WordPressConfig = {}) {
    super(scope, id);
    const ns = bitnamiApp(this, {
      name: "wordpress",
      tag: "6.7.1-debian-12-r0",
      chart: "oci://registry-1.docker.io/bitnamicharts/wordpress",
      version: "34.2.6",
    }, config);
    exposeApp(this, { namespace: ns, serviceName: "wordpress", servicePort: 80, hostname: `${config.namespace || "wordpress"}.apps.local` });
  }
}
