import { Construct } from "constructs";
import { exposeApp } from "../lib/app-ingress.js";
import { Namespace } from "../.gen/providers/kubernetes/namespace/index.js";
import { AppDeployment } from "../lib/app-deployment.js";
import { Service } from "../.gen/providers/kubernetes/service/index.js";
import { PersistentVolumeClaim } from "../.gen/providers/kubernetes/persistent-volume-claim/index.js";
import { defaultServiceType } from "../lib/service-type.js";
import { bindingsFrom, jsonFrom } from "../lib/env-json.js";

export interface GitappConfig {
  readonly namespace?: string;
  readonly webRepo: string;
  readonly webTag: string;
  readonly containerPort?: number;
  readonly storage?: string;
  readonly serviceType?: string;
  readonly env?: string;
}

export class GitappApp extends Construct {
  constructor(scope: Construct, id: string, config: GitappConfig) {
    super(scope, id);

    const namespaceName = config.namespace || "gitapp";
    const binding = process.env.BINDINGS_JSON ? bindingsFrom(jsonFrom("BINDINGS_JSON", process.env.BINDINGS_JSON)) : { volumes: [], volumeMounts: [], env: [] };

    const containerPort = config.containerPort || 8080;
    const serviceType = config.serviceType || defaultServiceType();

    const envVars: { name: string; value: string }[] = [
      { name: "PORT", value: String(containerPort) },
    ];
    for (const line of (config.env ?? '').split('\n')) {
      const trimmed = line.trim();
      if (!trimmed || trimmed.startsWith('#')) continue;
      const eq = trimmed.indexOf('=');
      if (eq === -1) continue;
      envVars.push({ name: trimmed.slice(0, eq).trim(), value: trimmed.slice(eq + 1).trim() });
    }

    const ns = new Namespace(this, "ns", {
      metadata: {
        name: namespaceName,
      },
    });

    let dataPvc: PersistentVolumeClaim | undefined;
    if (config.storage) {
      dataPvc = new PersistentVolumeClaim(this, "data-pvc", {
        metadata: {
          name: "gitapp-data",
          namespace: ns.metadata.name,
        },
        spec: {
          accessModes: ["ReadWriteOnce"],
          resources: {
            requests: {
              storage: config.storage,
            },
          },
        },
        waitUntilBound: false,
      });
    }

    new AppDeployment(this, "gitapp-deployment", {
      waitForRollout: false,
      metadata: {
        name: "gitapp",
        namespace: ns.metadata.name,
        labels: { app: `gitapp-${id}` },
        annotations: { "secrets.infisical.com/auto-reload": "true" },
      },
      spec: {
        replicas: "1",
        selector: {
          matchLabels: { app: `gitapp-${id}` },
        },
        template: {
          metadata: {
            labels: { app: `gitapp-${id}` },
          },
          spec: {
            imagePullSecrets: [{ name: "gitea-registry" }],
            container: [
              {
                name: "gitapp",
                image: `${config.webRepo}:${config.webTag}`,
                port: [{ containerPort }],
                ...((envVars.length || binding.env.length) ? { env: [...envVars, ...binding.env] } : {}),
                envFrom: [
                  {
                    secretRef: {
                      name: `${namespaceName}-secrets`,
                      optional: true,
                    },
                  },
                ],
                resources: {
                  limits: { cpu: "1", memory: "1G" },
                  requests: { cpu: "100m", memory: "128M" },
                },
                ...((dataPvc || binding.volumeMounts.length) ? {
                  volumeMount: [
                    ...(dataPvc ? [{ name: "data", mountPath: "/data" }] : []),
                    ...binding.volumeMounts,
                  ],
                } : {}),
                readinessProbe: {
                  tcpSocket: [{ port: String(containerPort) }],
                  periodSeconds: 10,
                  failureThreshold: 6,
                },
                livenessProbe: {
                  tcpSocket: [{ port: String(containerPort) }],
                  periodSeconds: 15,
                  failureThreshold: 6,
                  initialDelaySeconds: 15,
                },
              },
            ],
            ...((dataPvc || binding.volumes.length) ? {
              volume: [
                ...(dataPvc ? [{
                  name: "data",
                  persistentVolumeClaim: { claimName: dataPvc.metadata.name },
                }] : []),
                ...binding.volumes,
              ],
            } : {}),
          },
        },
      },
    });

    new Service(this, "gitapp-service", {
      metadata: {
        name: "gitapp",
        namespace: ns.metadata.name,
      },
      spec: {
        type: serviceType,
        selector: { app: `gitapp-${id}` },
        port: [{ port: containerPort, targetPort: String(containerPort) }],
      },
    });

    exposeApp(this, {
      namespace: ns,
      serviceName: "gitapp",
      servicePort: containerPort,
      hostname: `${namespaceName}.apps.local`,
    });
  }
}
