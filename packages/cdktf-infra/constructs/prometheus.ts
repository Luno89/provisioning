import { Construct } from "constructs";
import { Release, type ReleaseSet } from "../.gen/providers/helm/release/index.js";
import { Namespace } from "../.gen/providers/kubernetes/namespace/index.js";
import { defaultServiceType } from "../lib/service-type.js";
import { HELM_CEILING_SECONDS } from "../lib/helm-ceiling.js";
import { chartRepository } from "../lib/chart-source.js";
import { GRAFANA_ASKS_NOBODY } from "../lib/grafana-asks-nobody.js";

export interface PrometheusConfig {
  readonly namespace?: string;
  readonly webRepo?: string;
  readonly webTag?: string;
  readonly serverStorage?: string;
  readonly serviceType?: string;
}

export class PrometheusApp extends Construct {
  constructor(scope: Construct, id: string, config: PrometheusConfig = {}) {
    super(scope, id);

    const namespaceName = config.namespace || "monitoring";
    const ns = new Namespace(this, "ns", {
      metadata: {
        name: namespaceName,
      },
    });

    const serviceType = config.serviceType || defaultServiceType();

    const helmValues: ReleaseSet[] = [
      { name: "grafana.enabled", value: "true" },
      ...GRAFANA_ASKS_NOBODY,
      { name: "prometheus.prometheusSpec.service.type", value: serviceType }
    ];

    if (config.serverStorage) {
      helmValues.push({ name: "prometheus.prometheusSpec.storageSpec.volumeClaimTemplate.spec.resources.requests.storage", value: config.serverStorage });
    }

    if (config.webRepo) {
      helmValues.push({ name: "prometheus.prometheusSpec.image.repository", value: config.webRepo });
    }
    if (config.webTag) {
      helmValues.push({ name: "prometheus.prometheusSpec.image.tag", value: config.webTag });
    }

    new Release(this, "prometheus-release", {
      wait: false,
      timeout: HELM_CEILING_SECONDS,
      name: "prometheus",
      repository: chartRepository("https://prometheus-community.github.io/helm-charts"),
      chart: "kube-prometheus-stack",
      version: "91.7.0",
      namespace: ns.metadata.name,
      set: helmValues,
    });
  }
}
