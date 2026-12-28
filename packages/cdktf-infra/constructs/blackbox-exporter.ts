import { Construct } from "constructs";
import { Release } from "../.gen/providers/helm/release/index.js";
import { HELM_CEILING_SECONDS } from "../lib/helm-ceiling.js";
import { chartRepository } from "../lib/chart-source.js";

const ANSWERS = [200, 201, 202, 203, 204, 206, 301, 302, 303, 307, 308];

export class BlackboxExporterStack extends Construct {
  constructor(scope: Construct, id: string) {
    super(scope, id);

    new Release(this, "blackbox-exporter-release", {
      wait: false,
      timeout: HELM_CEILING_SECONDS,
      name: "blackbox-exporter",
      repository: chartRepository("https://prometheus-community.github.io/helm-charts"),
      chart: "prometheus-blackbox-exporter",
      version: "11.19.1",
      namespace: "monitoring",
      reuseValues: true,
      set: [
        {
          name: "fullnameOverride",
          value: "blackbox-exporter",
        },
      ],
      values: [
        [
          "config:",
          "  modules:",
          "    http_2xx:",
          "      prober: http",
          "      timeout: 5s",
          "      http:",
          "        valid_http_versions: [\"HTTP/1.1\", \"HTTP/2.0\"]",
          "        follow_redirects: false",
          `        valid_status_codes: [${ANSWERS.join(", ")}]`,
          "        preferred_ip_protocol: ip4",
          "    tcp_connect:",
          "      prober: tcp",
          "      timeout: 5s",
          "      tcp:",
          "        preferred_ip_protocol: ip4",
          "",
        ].join("\n"),
      ],
    });
  }
}
