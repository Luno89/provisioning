import type { Construct } from "constructs";
import { Deployment, type DeploymentConfig, type DeploymentSpecTemplateSpec, type DeploymentSpecTemplateSpecContainer } from "../.gen/providers/kubernetes/deployment/index.js";
import { listOf, type VpnConfig, VpnService } from "./vpn-service.js";

const keepsADisk = ({ volume }: DeploymentSpecTemplateSpec): boolean => Array.isArray(volume) && volume.some((one) => one.persistentVolumeClaim !== undefined);

const readyWhenItAnswers = (container: DeploymentSpecTemplateSpecContainer): DeploymentSpecTemplateSpecContainer => {
  const answersAt = listOf(container.port, "ports", "when it is ready").find(({ protocol }) => (protocol ?? "TCP") === "TCP");
  if (container.readinessProbe || !answersAt) return container;
  return { ...container, readinessProbe: { tcpSocket: [{ port: String(answersAt.containerPort) }], periodSeconds: 5 } };
};

export class AppDeployment extends Deployment {
  constructor(scope: Construct, id: string, config: DeploymentConfig) {
    const pod = config.spec.template.spec;
    super(scope, id, {
      ...config,
      spec: {
        ...(keepsADisk(pod) ? { strategy: { type: "Recreate" } } : {}),
        ...config.spec,
        template: { ...config.spec.template, spec: { ...pod, container: listOf(pod.container, "containers", "when it is ready").map(readyWhenItAnswers), automountServiceAccountToken: false } },
      },
    });
  }
}

export function appDeployment(scope: Construct, id: string, app: { name: string; namespace: string; label: string; pod: DeploymentSpecTemplateSpec; vpn: VpnConfig; marks?: Readonly<Record<string, string>> }): AppDeployment {
  VpnService.apply(scope, app.namespace, app.pod, app.vpn);
  const labels = { ...app.marks, app: app.label };
  return new AppDeployment(scope, id, {
    waitForRollout: false,
    metadata: { name: app.name, namespace: app.namespace, labels },
    spec: {
      replicas: "1",
      selector: { matchLabels: { app: app.label } },
      template: { metadata: { labels }, spec: app.pod },
    },
  });
}
