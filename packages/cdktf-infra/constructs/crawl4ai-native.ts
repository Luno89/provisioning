import { randomBytes } from "node:crypto";
import { Construct } from "constructs";
import { Namespace } from "../.gen/providers/kubernetes/namespace/index.js";
import { type DeploymentSpecTemplateSpec } from "../.gen/providers/kubernetes/deployment/index.js";
import { AppDeployment } from "../lib/app-deployment.js";
import { Service } from "../.gen/providers/kubernetes/service/index.js";
import { Secret } from "../.gen/providers/kubernetes/secret/index.js";
import { type VpnConfig, VpnService } from "../lib/vpn-service.js";
import { createAppIngress } from "../lib/app-ingress.js";
import { createAppProbe } from "../lib/app-probe.js";
import { defaultServiceType } from "../lib/service-type.js";

export interface Crawl4aiNativeConfig extends VpnConfig {
  readonly namespace?: string;
  readonly webRepo?: string;
  readonly webTag?: string;
  readonly serviceType?: string;
  readonly apiToken?: string;
  readonly memoryLimit?: string;
  readonly shmSize?: string;
}

export class Crawl4aiNativeApp extends Construct {
  constructor(scope: Construct, id: string, config: Crawl4aiNativeConfig = {}) {
    super(scope, id);

    const namespaceName = config.namespace || "crawl4ai";
    const image = `${config.webRepo || "unclecode/crawl4ai"}:${config.webTag || "latest@sha256:0b05666882bfb67f45d559a5b827839c54127b74aedd723f8ab338a3571b5fc9"}`;
    const serviceType = config.serviceType || defaultServiceType();
    const memoryLimit = config.memoryLimit || "4Gi";
    const shmSize = config.shmSize || "1Gi";

    const ns = new Namespace(this, "ns", {
      metadata: { name: namespaceName },
    });

    const apiToken = config.apiToken || randomBytes(32).toString("hex");

    const secret = new Secret(this, "secret", {
      metadata: { name: "crawl4ai-secret", namespace: ns.metadata.name },
      data: { api_token: apiToken },
      type: "Opaque",
    });

    const podSpec: DeploymentSpecTemplateSpec = {
      container: [
        {
          name: "crawl4ai",
          image,
          env: [
            {
              name: "CRAWL4AI_API_TOKEN",
              valueFrom: { secretKeyRef: { name: secret.metadata.name, key: "api_token" } },
            },
            { name: "CRAWL4AI_PORT", value: "11235" },
          ],
          port: [{ containerPort: 11235 }],
          volumeMount: [{ name: "shm", mountPath: "/dev/shm" }],
          resources: {
            limits: { memory: memoryLimit, cpu: "2000m" },
            requests: { memory: "512Mi", cpu: "200m" },
          },
        },
      ],
      volume: [
        {
          name: "shm",
          emptyDir: { medium: "Memory", sizeLimit: shmSize },
        },
      ],
    };

    VpnService.apply(this, ns.metadata.name, podSpec, config);

    new AppDeployment(this, "crawl4ai-deployment", {
      waitForRollout: false,
      metadata: {
        name: "crawl4ai",
        namespace: ns.metadata.name,
        labels: { app: `crawl4ai-${id}` },
      },
      spec: {
        replicas: "1",
        selector: { matchLabels: { app: `crawl4ai-${id}` } },
        template: {
          metadata: { labels: { app: `crawl4ai-${id}` } },
          spec: podSpec,
        },
      },
    });

    new Service(this, "crawl4ai-service", {
      metadata: { name: "crawl4ai", namespace: ns.metadata.name },
      spec: {
        type: serviceType,
        selector: { app: `crawl4ai-${id}` },
        port: [{ port: 11235, targetPort: "11235" }],
      },
    });

    createAppIngress(this, "ingress", {
      namespace: ns,
      serviceName: "crawl4ai",
      servicePort: 11235,
      hostname: `${namespaceName}.apps.local`,
    });

    createAppProbe(this, "probe", {
      namespace: ns,
      serviceName: "crawl4ai",
      servicePort: 11235,
      path: "/health",
    });
  }
}
