import { Construct } from "constructs";
import { exposeApp } from "../lib/app-ingress.js";
import { Release, type ReleaseSet } from "../.gen/providers/helm/release/index.js";
import { Namespace } from "../.gen/providers/kubernetes/namespace/index.js";
import { ServiceAccount } from "../.gen/providers/kubernetes/service-account/index.js";
import { defaultServiceType } from "../lib/service-type.js";
import { HELM_CEILING_SECONDS } from "../lib/helm-ceiling.js";
import { chartRepository } from "../lib/chart-source.js";

export interface AudiobookshelfConfig {
  readonly namespace?: string;
  readonly webRepo?: string;
  readonly webTag?: string;
  readonly metadataStorage?: string;
  readonly configStorage?: string;
  readonly libraryStorage?: string;
  readonly serviceType?: string;
}

export class AudiobookshelfApp extends Construct {
  constructor(scope: Construct, id: string, config: AudiobookshelfConfig = {}) {
    super(scope, id);

    const namespaceName = config.namespace || "audiobookshelf";
    const ns = new Namespace(this, "ns", {
      metadata: {
        name: namespaceName,
      },
    });

    const serviceType = config.serviceType || defaultServiceType();

    const account = new ServiceAccount(this, "account", {
      metadata: { name: "audiobookshelf", namespace: ns.metadata.name },
      automountServiceAccountToken: false,
    });

    const helmValues: ReleaseSet[] = [
      { name: "serviceAccount.create", value: "false" },
      { name: "serviceAccount.name", value: "audiobookshelf" },
      { name: "service.type", value: serviceType },
      { name: "image.repository", value: config.webRepo || "ghcr.io/advplyr/audiobookshelf" },
      { name: "image.tag", value: config.webTag || "latest" }
    ];

    if (config.metadataStorage) {
      helmValues.push({ name: "persistence.metadata.size", value: config.metadataStorage });
    }
    if (config.configStorage) {
      helmValues.push({ name: "persistence.config.size", value: config.configStorage });
    }
    if (config.libraryStorage) {
      helmValues.push({ name: "persistence.audiobooks.size", value: config.libraryStorage });
    }

    new Release(this, "audiobookshelf-release", {
      wait: false,
      timeout: HELM_CEILING_SECONDS,
      name: "audiobookshelf",
      repository: chartRepository("https://charts.christianhuth.de"),
      chart: "audiobookshelf",
      version: "2.5.5",
      namespace: ns.metadata.name,
      set: helmValues,
      dependsOn: [account],
    });

    // Chart's Service is named after the release ("audiobookshelf"), port 8080 — confirmed via
    // `helm template` against the real chart, not assumed.
    exposeApp(this, {
      namespace: ns,
      serviceName: "audiobookshelf",
      servicePort: 8080,
      hostname: `${namespaceName}.apps.local`,
    });
  }
}
