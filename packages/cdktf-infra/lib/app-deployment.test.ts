import { Testing, TerraformStack } from "cdktf";
import { describe, expect, it } from "vitest";
import type { DeploymentSpecTemplateSpecContainer } from "../.gen/providers/kubernetes/deployment/index.js";
import { AppDeployment } from "./app-deployment.js";

interface Probe { tcp_socket?: { port: string }[]; http_get?: { path: string }; period_seconds?: number }
interface Made { spec: { template: { spec: { container: { name: string; readiness_probe?: Probe }[] } } } }

function readinessOf(container: DeploymentSpecTemplateSpecContainer[]): (Probe | undefined)[] {
  const stack = new TerraformStack(Testing.app(), "stack");
  new AppDeployment(stack, "app", { metadata: { name: "app" }, spec: { selector: { matchLabels: { app: "a" } }, template: { metadata: { labels: { app: "a" } }, spec: { container } } } });
  const { resource } = JSON.parse(Testing.synth(stack)) as { resource: { kubernetes_deployment: { app: Made } } };
  return resource.kubernetes_deployment.app.spec.template.spec.container.map((one) => one.readiness_probe);
}

describe("when an app counts as running", () => {
  it("is once it takes connections on the port it declares, not the moment its container starts", () => {
    expect(readinessOf([{ name: "web", image: "web", port: [{ containerPort: 80 }] }])).toEqual([{ tcp_socket: [{ port: "80" }], period_seconds: 5 }]);
  });

  it("is as the app itself says, where it has a check of its own", () => {
    const [own] = readinessOf([{ name: "web", image: "web", port: [{ containerPort: 80 }], readinessProbe: { httpGet: { path: "/health", port: "80" } } }]);
    expect(own?.tcp_socket).toBeUndefined();
    expect(own?.http_get).toMatchObject({ path: "/health" });
  });

  it("asks nothing of a container that declares no port, or only ports that take no connections", () => {
    expect(readinessOf([
      { name: "cache", image: "cache" },
      { name: "game", image: "game", port: [{ containerPort: 8211, protocol: "UDP" }] },
      { name: "both", image: "both", port: [{ containerPort: 8211, protocol: "UDP" }, { containerPort: 25575, protocol: "TCP" }] },
    ])).toEqual([undefined, undefined, { tcp_socket: [{ port: "25575" }], period_seconds: 5 }]);
  });
});
