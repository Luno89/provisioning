import { Construct } from "constructs";
import { Namespace } from "../.gen/providers/kubernetes/namespace/index.js";
import { AppDeployment } from "../lib/app-deployment.js";
import { Service } from "../.gen/providers/kubernetes/service/index.js";
import { Secret } from "../.gen/providers/kubernetes/secret/index.js";
import { ConfigMap } from "../.gen/providers/kubernetes/config-map/index.js";
import { PersistentVolumeClaim } from "../.gen/providers/kubernetes/persistent-volume-claim/index.js";
import { type VpnConfig, VpnService } from "../lib/vpn-service.js";
import { SignIn, type SignInBundle } from "../lib/sign-in.js";
import { createAppIngress } from "../lib/app-ingress.js";
import { createAppProbe } from "../lib/app-probe.js";
import type { RenderedAppConfig } from "../lib/env-json.js";

export type { RenderedAppConfig };

export interface SpecAppConfig extends VpnConfig {
  readonly rendered: RenderedAppConfig;
  readonly signIn?: SignInBundle;
}

export class SpecApp extends Construct {
  constructor(scope: Construct, id: string, config: SpecAppConfig) {
    super(scope, id);
    const { rendered } = config;

    const ns = new Namespace(this, "ns", { metadata: rendered.namespace.metadata });
    const namespaceName = rendered.namespace.metadata.name;

    if (rendered.secret) {
      new Secret(this, "secret", {
        metadata: { ...rendered.secret.metadata, namespace: ns.metadata.name },
        data: rendered.secret.data,
        type: rendered.secret.type,
      });
    }

    if (rendered.configMap) {
      new ConfigMap(this, "config", {
        metadata: { ...rendered.configMap.metadata, namespace: ns.metadata.name },
        data: rendered.configMap.data,
      });
    }

    rendered.pvcs.forEach((pvc, i) => {
      new PersistentVolumeClaim(this, `pvc-${i}`, {
        metadata: { ...pvc.metadata, namespace: ns.metadata.name },
        spec: pvc.spec,
        waitUntilBound: false,
      });
    });

    const podSpec = rendered.deployment.spec.template.spec;
    SignIn.apply(this, ns.metadata.name, podSpec, config.signIn);
    VpnService.apply(this, ns.metadata.name, podSpec, config);

    new AppDeployment(this, "deployment", {
      waitForRollout: false,
      ...rendered.deployment,
      metadata: { ...rendered.deployment.metadata, namespace: ns.metadata.name },
    });

    new Service(this, "service", {
      ...rendered.service,
      metadata: { ...rendered.service.metadata, namespace: ns.metadata.name },
    });

    if (rendered.ingressPort) {
      createAppIngress(this, "ingress", {
        namespace: ns,
        serviceName: rendered.service.metadata.name,
        servicePort: rendered.ingressPort,
        hostname: `${namespaceName}.apps.local`,
      });
    }

    if (rendered.health) {
      createAppProbe(this, "probe", {
        namespace: ns,
        serviceName: rendered.service.metadata.name,
        servicePort: rendered.health.port,
        path: rendered.health.path,
      });
    }
  }
}
