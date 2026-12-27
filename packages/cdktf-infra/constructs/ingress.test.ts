import { Testing } from "cdktf";
import { afterEach, describe, expect, it, vi } from "vitest";
import { IngressStack } from "./ingress.js";

afterEach(() => { vi.unstubAllEnvs(); });

const traefikValues = (): Record<string, unknown> => {
  const synthed = JSON.parse(Testing.synthScope((scope) => { new IngressStack(scope, "ingress", new Set()); })) as { resource: { helm_release: Record<string, { values: string[] }> } };
  return JSON.parse(Object.values(synthed.resource.helm_release)[0]!.values[0]!) as Record<string, unknown>;
};

describe("the Traefik every app on a machine is reached through", () => {
  it("believes the address and scheme a person reached an app at only from the proxies it is told, and sees every other client as itself", () => {
    vi.stubEnv("INGRESS_SERVICE", "NodePort");
    vi.stubEnv("INGRESS_TRUSTED_IPS", JSON.stringify(["127.0.0.1/32", "10.42.0.0/24", "100.64.0.7/32"]));
    expect(traefikValues()).toMatchObject({
      service: { spec: { type: "NodePort", externalTrafficPolicy: "Local" } },
      ports: {
        web: { forwardedHeaders: { trustedIPs: ["127.0.0.1/32", "10.42.0.0/24", "100.64.0.7/32"] } },
        websecure: { forwardedHeaders: { trustedIPs: ["127.0.0.1/32", "10.42.0.0/24", "100.64.0.7/32"] } },
      },
    });
  });

  it("is not set up when it is not told which proxies to believe", () => {
    vi.stubEnv("INGRESS_SERVICE", "NodePort");
    vi.stubEnv("INGRESS_TRUSTED_IPS", "");
    expect(traefikValues).toThrow("INGRESS_TRUSTED_IPS");
    vi.stubEnv("INGRESS_TRUSTED_IPS", "[]");
    expect(traefikValues).toThrow("INGRESS_TRUSTED_IPS");
  });
});
