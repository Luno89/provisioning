import { Construct, Namespace, type DeploymentSpecTemplateSpec, AppDeployment, Service, exposeApp } from "../lib/native-app.js";
import { ConfigMap } from "../.gen/providers/kubernetes/config-map/index.js";
import { PersistentVolumeClaim } from "../.gen/providers/kubernetes/persistent-volume-claim/index.js";
import { type VpnConfig, VpnService } from "../lib/vpn-service.js";
import { defaultServiceType } from "../lib/service-type.js";

export interface VerdaccioNativeConfig extends VpnConfig {
  readonly namespace?: string;
  readonly webRepo?: string;
  readonly webTag?: string;
  readonly serviceType?: string;
  readonly upstream?: string;
  readonly storage?: string;
  readonly memoryLimit?: string;
}

export class VerdaccioNativeApp extends Construct {
  constructor(scope: Construct, id: string, config: VerdaccioNativeConfig = {}) {
    super(scope, id);

    const namespaceName = config.namespace || "verdaccio";
    const image = `${config.webRepo || "verdaccio/verdaccio"}:${config.webTag || "6"}`;
    const serviceType = config.serviceType || defaultServiceType();
    const upstream = config.upstream || "https://registry.npmjs.org/";
    const storage = config.storage || "20Gi";
    const memoryLimit = config.memoryLimit || "1Gi";

    const ns = new Namespace(this, "ns", { metadata: { name: namespaceName } });

    const configYaml = [
      "storage: /verdaccio/storage",
      "",
      "uplinks:",
      "  npmjs:",
      `    url: ${upstream}`,
      "    timeout: 30s",
      "    maxage: 2m",
      "    cache: true",
      "",
      "packages:",
      "  '@*/*':",
      "    access: $all",
      "    publish: $authenticated",
      "    proxy: npmjs",
      "  '**':",
      "    access: $all",
      "    publish: $authenticated",
      "    proxy: npmjs",
      "",
      "auth:",
      "  htpasswd:",
      "    file: /verdaccio/storage/htpasswd",
      "    max_users: -1",
      "",
      "log: { type: stdout, format: pretty-timestamped, level: warn }",
      "",
      "listen: 0.0.0.0:4873",
      "",
      "web:",
      "  enable: true",
      "  title: Koala package mirror",
      "",
    ].join("\n");

    const conf = new ConfigMap(this, "config", {
      metadata: { name: "verdaccio-config", namespace: ns.metadata.name },
      data: { "config.yaml": configYaml },
    });

    const pvc = new PersistentVolumeClaim(this, "storage-pvc", {
      metadata: { name: "verdaccio-storage-pvc", namespace: ns.metadata.name },
      spec: { accessModes: ["ReadWriteOnce"], resources: { requests: { storage } } },
      waitUntilBound: false,
    });

    const podSpec: DeploymentSpecTemplateSpec = {
      securityContext: { runAsUser: "10001", runAsGroup: "65533", fsGroup: "65533" },
      container: [
        {
          name: "verdaccio",
          image,
          command: ["/bin/sh", "-c"],
          args: [[
            "mkdir -p /verdaccio/conf",
            "&& cp /config-src/config.yaml /verdaccio/conf/config.yaml",
            "&& exec verdaccio --config /verdaccio/conf/config.yaml",
          ].join(" ")],
          port: [{ containerPort: 4873 }],
          volumeMount: [
            { name: "storage", mountPath: "/verdaccio/storage" },
            { name: "config-src", mountPath: "/config-src", readOnly: true },
            { name: "conf", mountPath: "/verdaccio/conf" },
          ],
          resources: {
            limits: { memory: memoryLimit, cpu: "1000m" },
            requests: { memory: "128Mi", cpu: "50m" },
          },
          livenessProbe: {
            httpGet: { path: "/-/ping", port: "4873" },
            initialDelaySeconds: 20,
            periodSeconds: 20,
          },
          readinessProbe: {
            httpGet: { path: "/-/ping", port: "4873" },
            initialDelaySeconds: 10,
            periodSeconds: 10,
          },
        },
      ],
      volume: [
        { name: "storage", persistentVolumeClaim: { claimName: pvc.metadata.name } },
        { name: "config-src", configMap: { name: conf.metadata.name } },
        { name: "conf", emptyDir: {} },
      ],
    };

    VpnService.apply(this, ns.metadata.name, podSpec, config);

    new AppDeployment(this, "verdaccio-deployment", {
      waitForRollout: false,
      metadata: { name: "verdaccio", namespace: ns.metadata.name, labels: { app: `verdaccio-${id}` } },
      spec: {
        replicas: "1",
        strategy: { type: "Recreate" },
        selector: { matchLabels: { app: `verdaccio-${id}` } },
        template: { metadata: { labels: { app: `verdaccio-${id}` } }, spec: podSpec },
      },
    });

    new Service(this, "verdaccio-service", {
      metadata: { name: "verdaccio", namespace: ns.metadata.name },
      spec: {
        type: serviceType,
        selector: { app: `verdaccio-${id}` },
        port: [{ port: 4873, targetPort: "4873" }],
      },
    });

    exposeApp(this, {
      namespace: ns,
      serviceName: "verdaccio",
      servicePort: 4873,
      hostname: `${namespaceName}.apps.local`,
      path: "/-/ping",
    });
  }
}
