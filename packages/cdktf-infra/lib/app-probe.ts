import { Construct } from "constructs";
import { Manifest } from "../.gen/providers/kubernetes/manifest/index.js";
import type { Namespace } from "../.gen/providers/kubernetes/namespace/index.js";

export interface AppProbeConfig {
  readonly namespace: Namespace;
  readonly serviceName: string;
  readonly servicePort: number;
  readonly path?: string;
  readonly module?: string;
}

export function probeTarget(config: Pick<AppProbeConfig, "serviceName" | "servicePort" | "path"> & { readonly namespace: string }): string {
  const path = config.path ? (config.path.startsWith("/") ? config.path : `/${config.path}`) : "";
  return `${probedHost(config.serviceName, config.namespace)}:${config.servicePort}${path}`;
}

export const probedHost = (serviceName: string, namespace: string): string => `${serviceName}.${namespace}.svc.cluster.local`;

export function createAppProbe(scope: Construct, id: string, config: AppProbeConfig): Manifest {
  const namespace = config.namespace.metadata.name;
  const target = probeTarget({ ...config, namespace });
  return new Manifest(scope, id, {
    manifest: {
      apiVersion: "monitoring.coreos.com/v1",
      kind: "Probe",
      metadata: {
        name: "app",
        namespace,
        labels: {
          release: "kube-prometheus-stack",
        },
      },
      spec: {
        prober: {
          url: "blackbox-exporter.monitoring.svc.cluster.local:9115",
        },
        module: config.module ?? "http_2xx",
        targets: {
          staticConfig: {
            static: [target],
            labels: {
              namespace,
              app: config.serviceName,
            },
          },
        },
      },
    },
  });
}
