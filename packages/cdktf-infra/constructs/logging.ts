import { Construct } from "constructs";
import { Release } from "../.gen/providers/helm/release/index.js";
import { NetworkPolicyV1 } from "../.gen/providers/kubernetes/network-policy-v1/index.js";
import { LOGGING_NETWORK_POLICIES, LOKI_VALUES, PROMTAIL_VALUES } from "../lib/logging-values.js";
import { HELM_CEILING_SECONDS } from "../lib/helm-ceiling.js";
import { helmValues } from "../lib/helm-values.js";
import { chartRepository } from "../lib/chart-source.js";

export class LoggingStack extends Construct {
  constructor(scope: Construct, id: string) {
    super(scope, id);

    new Release(this, "loki-release", {
      wait: false,
      timeout: HELM_CEILING_SECONDS,
      name: "loki",
      repository: chartRepository("https://grafana.github.io/helm-charts"),
      chart: "loki",
      version: "7.3.0",
      namespace: "monitoring",
      values: helmValues(LOKI_VALUES),
    });

    new Release(this, "promtail-release", {
      wait: false,
      timeout: HELM_CEILING_SECONDS,
      name: "promtail",
      repository: chartRepository("https://grafana.github.io/helm-charts"),
      chart: "promtail",
      version: "6.17.1",
      namespace: "monitoring",
      values: helmValues(PROMTAIL_VALUES),
    });

    for (const [id, policy] of Object.entries(LOGGING_NETWORK_POLICIES)) new NetworkPolicyV1(this, id, policy);
  }
}
