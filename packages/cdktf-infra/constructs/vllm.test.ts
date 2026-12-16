import { Testing } from "cdktf";
import type { Construct } from "constructs";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { VllmApp, type VllmConfig } from "./vllm.js";

const serveOf = (config: Partial<VllmConfig>): string => {
  const build = (scope: Construct) => new VllmApp(scope, "app", { image: "vllm/vllm-openai:v0.32.0", gpuVendor: "nvidia", gpuResource: "nvidia.com/gpu", gpuCount: 1, model: "Qwen/Qwen2.5-0.5B-Instruct", ...config });
  const synthed = JSON.parse(Testing.synthScope((scope) => { build(scope); })) as { resource: { kubernetes_deployment: Record<string, { spec: { template: { spec: { container: { args?: string[] }[] } } } }> } };
  return Object.values(synthed.resource.kubernetes_deployment)[0]?.spec.template.spec.container[0]?.args?.[0] ?? "";
};

beforeEach(() => { vi.stubEnv("APP_SERVICE_TYPE", "NodePort"); });
afterEach(() => { vi.unstubAllEnvs(); });

describe("vLLM's tool calling", () => {
  it("serves tools with the parser it was given", () => {
    const serve = serveOf({ model: "Qwen/Qwen2.5-0.5B-Instruct", toolCallingEnabled: true, toolCallParser: "hermes" });
    expect(serve).toContain("--enable-auto-tool-choice");
    expect(serve).toContain("--tool-call-parser hermes");
  });

  it("is refused when tool calling is on and no parser was given, rather than served without tools", () => {
    expect(() => serveOf({ model: "someone/their-own-model", toolCallingEnabled: true })).toThrow("vLLM with tool calling on needs a tool call parser for someone/their-own-model: pick one, or turn tool calling off");
  });

  it("serves no tools when tool calling is off", () => {
    expect(serveOf({ toolCallingEnabled: false, toolCallParser: "hermes" })).not.toContain("--enable-auto-tool-choice");
  });
});

describe("vLLM's probe", () => {
  it("asks the server's health, since vLLM serves nothing at its root and the probe would call it down forever", () => {
    const synthed = JSON.parse(Testing.synthScope((scope) => { new VllmApp(scope, "app", { image: "vllm/vllm-openai:v0.32.0", gpuVendor: "nvidia", gpuResource: "nvidia.com/gpu", gpuCount: 1, model: "Qwen/Qwen2.5-0.5B-Instruct", toolCallingEnabled: false }); })) as { resource: { kubernetes_manifest: Record<string, { manifest: { kind: string; spec?: { targets?: { staticConfig?: { static?: string[] } } } } }> } };
    const probe = Object.values(synthed.resource.kubernetes_manifest).find((entry) => entry.manifest.kind === "Probe");
    expect(probe?.manifest.spec?.targets?.staticConfig?.static?.[0]).toMatch(/:8000\/health$/);
  });
});

interface ServerPod {
  enable_service_links?: boolean;
  container: { env?: { name: string; value?: string }[]; startup_probe?: unknown; liveness_probe?: unknown; readiness_probe?: unknown }[];
}

const deploymentOf = (config: Partial<VllmConfig>): { progress_deadline_seconds?: number; template: { spec: ServerPod } } => {
  const synthed = JSON.parse(Testing.synthScope((scope) => { new VllmApp(scope, "app", { image: "vllm/vllm-openai:v0.32.0", gpuVendor: "amd", gpuResource: "amd.com/gpu", gpuCount: 1, model: "amd/Qwen3.8-27B-Quark-AWQ-MXFP4", ...config }); })) as { resource: { kubernetes_deployment: Record<string, { spec: { progress_deadline_seconds?: number; template: { spec: ServerPod } } }> } };
  const deployment = Object.values(synthed.resource.kubernetes_deployment)[0]?.spec;
  if (!deployment) throw new Error("no deployment was synthesized");
  return deployment;
};

const podOf = (config: Partial<VllmConfig>): ServerPod => deploymentOf(config).template.spec;

describe("vLLM's start", () => {
  it("has no probe or progress deadline that judges a slow first start: only readiness, which gates traffic, while Koala's own watch judges a start that can never finish", () => {
    const deployment = deploymentOf({});
    const server = deployment.template.spec.container[0];
    expect(deployment.progress_deadline_seconds).toBeUndefined();
    expect(server?.startup_probe).toBeUndefined();
    expect(server?.liveness_probe).toBeUndefined();
    expect(server?.readiness_probe).toBeDefined();
  });

  it("hears none of Kubernetes' service-link variables and sets no VLLM_ variable vLLM does not know, naming the model it serves as Koala's own", () => {
    const pod = podOf({});
    expect(pod.enable_service_links).toBe(false);
    const env = pod.container[0]?.env ?? [];
    expect(env.filter((one) => one.name.startsWith("VLLM_"))).toEqual([]);
    expect(env).toContainEqual({ name: "KOALA_MODEL", value: "amd/Qwen3.8-27B-Quark-AWQ-MXFP4" });
  });
});
