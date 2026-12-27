import { Construct } from "constructs";
import type { ITerraformDependable } from "cdktf";
import { Release } from "../.gen/providers/helm/release/index.js";
import { HELM_CEILING_SECONDS } from "../lib/helm-ceiling.js";
import { chartRepository } from "../lib/chart-source.js";
import { ownedNamespace } from "./owned-namespace.js";

function trustedProxiesFrom(raw: string | undefined): string[] {
  const missing = "the cluster stack is told which proxies Traefik believes about the address a person reached, as a JSON list of ranges in INGRESS_TRUSTED_IPS";
  if (!raw?.trim()) throw new Error(`${missing}, and it was not`);
  const parsed: unknown = JSON.parse(raw);
  if (!Array.isArray(parsed) || parsed.length === 0 || !parsed.every((range) => typeof range === "string" && range !== "")) throw new Error(`${missing}, and it was given ${raw}`);
  return parsed as string[];
}

export class IngressStack extends Construct {
  constructor(scope: Construct, id: string, existing: ReadonlySet<string>, dependsOn?: ITerraformDependable[]) {
    super(scope, id);

    const ns = ownedNamespace(this, "ingress-ns", "traefik", existing);

    const serviceType = process.env.INGRESS_SERVICE;
    if (!serviceType) throw new Error("the cluster stack is told how Traefik's Service is reached, in INGRESS_SERVICE, and it was not");
    const trustedIPs = trustedProxiesFrom(process.env.INGRESS_TRUSTED_IPS);

    new Release(this, "traefik-release", {
      wait: false,
      timeout: HELM_CEILING_SECONDS,
      name: "traefik",
      repository: chartRepository("https://traefik.github.io/charts"),
      chart: "traefik",
      version: "41.4.0",
      namespace: ns.metadata.name,
      ...(dependsOn && dependsOn.length > 0 ? { dependsOn } : {}),
      cleanupOnFail: true,
      forceUpdate: true,
      values: [
        JSON.stringify({
          ingressClass: {
            enabled: true,
          },
          service: {
            spec: {
              type: serviceType,
              externalTrafficPolicy: "Local",
            },
          },
          ports: {
            web: { forwardedHeaders: { trustedIPs } },
            websecure: { forwardedHeaders: { trustedIPs } },
          },
          api: {
            dashboard: true,
            insecure: true,
          },
          metrics: {
            prometheus: {
              addServicesLabels: true,
              service: {
                enabled: true,
              },
              serviceMonitor: {
                enabled: true,
                additionalLabels: {
                  release: "kube-prometheus-stack",
                },
              },
            },
          },
        }),
      ],
      set: [
        {
          name: "service.spec.type",
          value: serviceType,
        },
      ],
    });
  }
}
