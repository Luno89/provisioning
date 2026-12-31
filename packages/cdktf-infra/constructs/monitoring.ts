import type { Construct } from "constructs";
import { Release } from "../.gen/providers/helm/release";
import { HELM_CEILING_SECONDS } from "../lib/helm-ceiling.js";
import { chartRepository } from "../lib/chart-source.js";
import { GRAFANA_ASKS_NOBODY } from "../lib/grafana-asks-nobody.js";
import { InMonitoringNamespace } from "./owned-namespace.js";

export class MonitoringStack extends InMonitoringNamespace {
  public readonly prometheusRelease: Release;

  constructor(scope: Construct, id: string, existing: ReadonlySet<string>) {
    super(scope, id, existing);

    this.prometheusRelease = new Release(this, "prometheus-stack", {
      name: "kube-prometheus-stack",
      repository: chartRepository("https://prometheus-community.github.io/helm-charts"),
      chart: "kube-prometheus-stack",
      version: "91.7.0",
      namespace: this.namespace.metadata.name,
      reuseValues: true,
      wait: false,
      timeout: HELM_CEILING_SECONDS,
      set: [
        {
          name: "grafana.enabled",
          value: "true",
        },
        ...GRAFANA_ASKS_NOBODY,
        ...(process.env.KOALA_CLUSTER === "true" ? [{ name: "prometheus.prometheusSpec.enableRemoteWriteReceiver", value: "true" }] : []),
      ],
    });
  }
}
