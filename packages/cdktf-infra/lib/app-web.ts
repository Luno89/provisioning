import { Construct } from "constructs";
import { ConfigMap } from "../.gen/providers/kubernetes/config-map/index.js";
import type { Namespace } from "../.gen/providers/kubernetes/namespace/index.js";
import { createAppProbe } from "./app-probe.js";

export interface AppWebConfig {
  readonly namespace: Namespace;
  readonly serviceName: string;
  readonly servicePort: number;
}

export function nameWebService(scope: Construct, id: string, config: AppWebConfig): ConfigMap {
  return new ConfigMap(scope, id, {
    metadata: { name: "koala-web", namespace: config.namespace.metadata.name },
    data: { service: config.serviceName, port: String(config.servicePort) },
  });
}

export interface ExposedAppConfig extends AppWebConfig {
  readonly path?: string;
  readonly module?: string;
}

export function exposeApp(scope: Construct, config: ExposedAppConfig): void {
  nameWebService(scope, "web", config);
  createAppProbe(scope, "probe", {
    namespace: config.namespace,
    serviceName: config.serviceName,
    servicePort: config.servicePort,
    ...(config.path === undefined ? {} : { path: config.path }),
    ...(config.module === undefined ? {} : { module: config.module }),
  });
}
