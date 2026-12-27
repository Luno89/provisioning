import { Construct } from "constructs";
import { IngressV1 } from "../.gen/providers/kubernetes/ingress-v1/index.js";
import type { Namespace } from "../.gen/providers/kubernetes/namespace/index.js";
import { createAppProbe } from "./app-probe.js";

export interface AppIngressConfig {
  readonly namespace: Namespace;
  readonly serviceName: string;
  readonly servicePort: number;
  readonly hostname: string;
}

export function createAppIngress(scope: Construct, id: string, config: AppIngressConfig): IngressV1 {
  return new IngressV1(scope, id, {
    metadata: {
      name: "app",
      namespace: config.namespace.metadata.name,
    },
    spec: {
      ingressClassName: "traefik",
      rule: [
        {
          host: config.hostname,
          http: {
            path: [
              {
                path: "/",
                pathType: "Prefix",
                backend: {
                  service: {
                    name: config.serviceName,
                    port: { number: config.servicePort },
                  },
                },
              },
            ],
          },
        },
      ],
    },
    waitForLoadBalancer: false,
  });
}

export interface ExposedAppConfig extends AppIngressConfig {
  readonly path?: string;
  readonly module?: string;
}

export function exposeApp(scope: Construct, config: ExposedAppConfig): void {
  createAppIngress(scope, "ingress", config);
  createAppProbe(scope, "probe", {
    namespace: config.namespace,
    serviceName: config.serviceName,
    servicePort: config.servicePort,
    ...(config.path === undefined ? {} : { path: config.path }),
    ...(config.module === undefined ? {} : { module: config.module }),
  });
}
