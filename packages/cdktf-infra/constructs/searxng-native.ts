import { randomBytes } from "node:crypto";
import { Construct } from "constructs";
import { exposeApp } from "../lib/app-ingress.js";
import { Namespace } from "../.gen/providers/kubernetes/namespace/index.js";
import { type DeploymentSpecTemplateSpec } from "../.gen/providers/kubernetes/deployment/index.js";
import { AppDeployment } from "../lib/app-deployment.js";
import { Service } from "../.gen/providers/kubernetes/service/index.js";
import { ConfigMap } from "../.gen/providers/kubernetes/config-map/index.js";
import { Secret } from "../.gen/providers/kubernetes/secret/index.js";
import { type VpnConfig, VpnService } from "../lib/vpn-service.js";
import { defaultServiceType } from "../lib/service-type.js";

export interface SearxngNativeConfig extends VpnConfig {
  readonly namespace?: string;
  readonly webRepo?: string;
  readonly webTag?: string;
  readonly serviceType?: string;
  readonly secretKey?: string;
  readonly engines?: string;
}

export class SearxngNativeApp extends Construct {
  constructor(scope: Construct, id: string, config: SearxngNativeConfig = {}) {
    super(scope, id);

    const namespaceName = config.namespace || "searxng";
    const image = `${config.webRepo || "searxng/searxng"}:${config.webTag || "latest@sha256:0b9f3ddd85efc8df189e6543d65702abfa8f3ed1c32229a53f7707cd12b554ef"}`;
    const serviceType = config.serviceType || defaultServiceType();

    const ns = new Namespace(this, "ns", {
      metadata: { name: namespaceName },
    });

    const secretKey = config.secretKey || randomBytes(32).toString("hex");

    const secret = new Secret(this, "secret", {
      metadata: { name: "searxng-secret", namespace: ns.metadata.name },
      data: { secret_key: secretKey },
      type: "Opaque",
    });

    const settingsYaml = [
      "use_default_settings: true",
      "server:",
      '  secret_key: "@SEARXNG_SECRET@"',
      "  limiter: false",
      "  image_proxy: false",
      "search:",
      "  formats:",
      "    - html",
      "    - json",
      "  default_lang: all",
      ...(config.engines
        ? ["engines:", ...config.engines.split(",").map((e) => e.trim()).filter(Boolean).flatMap((e) => [
            `  - name: ${e}`,
            "    disabled: false",
          ])]
        : []),
      "",
    ].join("\n");

    const settings = new ConfigMap(this, "settings", {
      metadata: { name: "searxng-settings", namespace: ns.metadata.name },
      data: { "settings.yml": settingsYaml },
    });

    const podSpec: DeploymentSpecTemplateSpec = {
      container: [
        {
          name: "searxng",
          image,
          command: ["/bin/sh", "-c"],
          args: [[
            "cp /config-src/settings.yml /etc/searxng/settings.yml",
            '&& sed -i "s|@SEARXNG_SECRET@|$SEARXNG_SECRET|" /etc/searxng/settings.yml',
            "&& exec /usr/local/searxng/entrypoint.sh",
          ].join(" ")],
          env: [
            { name: "SEARXNG_BIND_ADDRESS", value: "0.0.0.0" },
            { name: "SEARXNG_PORT", value: "8080" },
            {
              name: "SEARXNG_SECRET",
              valueFrom: { secretKeyRef: { name: secret.metadata.name, key: "secret_key" } },
            },
          ],
          port: [{ containerPort: 8080 }],
          volumeMount: [{ name: "settings", mountPath: "/config-src", readOnly: true }],
          resources: {
            limits: { memory: "1Gi", cpu: "1000m" },
            requests: { memory: "256Mi", cpu: "100m" },
          },
        },
      ],
      volume: [{ name: "settings", configMap: { name: settings.metadata.name } }],
    };

    VpnService.apply(this, ns.metadata.name, podSpec, config);

    new AppDeployment(this, "searxng-deployment", {
      waitForRollout: false,
      metadata: {
        name: "searxng",
        namespace: ns.metadata.name,
        labels: { app: `searxng-${id}` },
      },
      spec: {
        replicas: "1",
        selector: { matchLabels: { app: `searxng-${id}` } },
        template: {
          metadata: { labels: { app: `searxng-${id}` } },
          spec: podSpec,
        },
      },
    });

    new Service(this, "searxng-service", {
      metadata: { name: "searxng", namespace: ns.metadata.name },
      spec: {
        type: serviceType,
        selector: { app: `searxng-${id}` },
        port: [{ port: 8080, targetPort: "8080" }],
      },
    });

    exposeApp(this, {
      namespace: ns,
      serviceName: "searxng",
      servicePort: 8080,
      hostname: `${namespaceName}.apps.local`,
    });
  }
}
