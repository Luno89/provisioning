import type { Construct } from "constructs";
import { Namespace } from "../.gen/providers/kubernetes/namespace/index.js";
import { defaultServiceType } from "./service-type.js";
import { HELM_CEILING_SECONDS } from "./helm-ceiling.js";
import { Release, type ReleaseSet } from "../.gen/providers/helm/release/index.js";

interface BitnamiImages {
  readonly webRepo?: string;
  readonly webTag?: string;
  readonly dbRepo?: string;
  readonly dbTag?: string;
}

export interface BitnamiAppConfig extends BitnamiImages {
  readonly namespace?: string;
  readonly dbStorage?: string;
  readonly webStorage?: string;
  readonly serviceType?: string;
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

function bitnamiValues(asked: BitnamiAppConfig, web: { repo: string; tag: string }): ReleaseSet[] {
  const webImage = resolveBitnamiImage(asked.webRepo || "", web.repo);
  const db = resolveBitnamiImage(asked.dbRepo || "", "bitnami/mariadb");
  return [
    { name: "service.type", value: asked.serviceType || defaultServiceType() },
    { name: "global.security.allowInsecureImages", value: "true" },
    { name: "image.registry", value: webImage.registry },
    { name: "image.repository", value: webImage.repository },
    { name: "image.tag", value: asked.webTag || web.tag },
    { name: "mariadb.image.registry", value: db.registry },
    { name: "mariadb.image.repository", value: db.repository },
    { name: "mariadb.image.tag", value: asked.dbTag || "11.4.5-debian-12-r1" },
  ];
}

const bitnamiStorageValues = (asked: BitnamiAppConfig): ReleaseSet[] => [
  ...(asked.dbStorage ? [{ name: "mariadb.primary.persistence.size", value: asked.dbStorage }] : []),
  ...(asked.webStorage ? [{ name: "persistence.size", value: asked.webStorage }] : []),
];

export interface BitnamiApp {
  readonly name: string;
  readonly tag: string;
  readonly chart: string;
  readonly version?: string;
  readonly signIn?: readonly ReleaseSet[];
}

export function bitnamiApp(scope: Construct, app: BitnamiApp, asked: BitnamiAppConfig): Namespace {
  const ns = new Namespace(scope, "ns", { metadata: { name: asked.namespace || app.name } });
  new Release(scope, `${app.name}-release`, {
    wait: false,
    timeout: HELM_CEILING_SECONDS,
    name: app.name,
    chart: app.chart,
    ...(app.version ? { version: app.version } : {}),
    namespace: ns.metadata.name,
    set: [...bitnamiValues(asked, { repo: `bitnami/${app.name}`, tag: app.tag }), ...(app.signIn ?? []), ...bitnamiStorageValues(asked)],
  });
  return ns;
}
