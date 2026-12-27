import { Construct } from "constructs";
import { exposeApp } from "../lib/app-web.js";
import { Release, type ReleaseSet } from "../.gen/providers/helm/release/index.js";
import { Namespace } from "../.gen/providers/kubernetes/namespace/index.js";
import { defaultServiceType } from "../lib/service-type.js";
import { HELM_CEILING_SECONDS } from "../lib/helm-ceiling.js";

export interface NextcloudConfig {
  readonly namespace?: string;
  readonly webRepo?: string;
  readonly webTag?: string;
  readonly dbRepo?: string;
  readonly dbTag?: string;
  readonly dbStorage?: string;
  readonly webStorage?: string;
  readonly serviceType?: string;
  readonly adminPassword?: string;
  readonly dbPassword?: string;
  readonly dbRootPassword?: string;
}

function resolveBitnamiImage(inputRepo: string, defaultRepo: string) {
  const repo = inputRepo || defaultRepo;
  if (repo.includes('/') && repo.split('/')[0].includes('.')) {
    const parts = repo.split('/');
    const registry = parts[0];
    const repository = parts.slice(1).join('/');
    return { registry, repository };
  }
  return {
    registry: "docker.io",
    repository: (repo.startsWith('bitnami/') || repo.startsWith('bitnamilegacy/')) ? repo : `bitnami/${repo}`
  };
}

export class NextcloudApp extends Construct {
  constructor(scope: Construct, id: string, config: NextcloudConfig = {}) {
    super(scope, id);

    const namespaceName = config.namespace || "nextcloud";
    const web = resolveBitnamiImage(config.webRepo || "", "bitnami/nextcloud");
    const db = resolveBitnamiImage(config.dbRepo || "", "bitnami/mariadb");

    const ns = new Namespace(this, "ns", {
      metadata: {
        name: namespaceName,
      },
    });

    const serviceType = config.serviceType || defaultServiceType();

    const helmValues: ReleaseSet[] = [
      { name: "service.type", value: serviceType },
      { name: "global.security.allowInsecureImages", value: "true" },
      { name: "image.registry", value: web.registry },
      { name: "image.repository", value: web.repository },
      { name: "image.tag", value: config.webTag || "30.0.5-debian-12-r1" },
      { name: "mariadb.image.registry", value: db.registry },
      { name: "mariadb.image.repository", value: db.repository },
      { name: "mariadb.image.tag", value: config.dbTag || "11.4.5-debian-12-r1" }
    ];

    if (config.adminPassword) {
      helmValues.push({ name: "nextcloudUsername", value: "admin" });
      helmValues.push({ name: "nextcloudPassword", value: config.adminPassword });
      helmValues.push({ name: "nextcloudHost", value: "nextcloud" });
    }
    if (config.dbPassword) helmValues.push({ name: "mariadb.auth.password", value: config.dbPassword });
    if (config.dbRootPassword) helmValues.push({ name: "mariadb.auth.rootPassword", value: config.dbRootPassword });
    if (config.dbStorage) {
      helmValues.push({ name: "mariadb.primary.persistence.size", value: config.dbStorage });
    }
    if (config.webStorage) {
      helmValues.push({ name: "persistence.size", value: config.webStorage });
    }

    new Release(this, "nextcloud-release", {
      wait: false,
      timeout: HELM_CEILING_SECONDS,
      name: "nextcloud",
      chart: "oci://registry-1.docker.io/bitnamicharts/nextcloud",
      namespace: ns.metadata.name,
      set: helmValues,
    });

    exposeApp(this, {
      namespace: ns,
      serviceName: "nextcloud",
      servicePort: 80,
    });
  }
}
