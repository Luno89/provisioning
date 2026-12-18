import { Testing } from "cdktf";
import type { Construct } from "constructs";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { RadianceApp } from "./radiance.js";
import { TabbyApiApp } from "./tabbyapi.js";
import { VllmApp } from "./vllm.js";

interface Pod {
  host_ipc?: boolean;
  host_network?: boolean;
  runtime_class_name?: string;
  container: { args?: string[]; env?: { name: string; value?: string; value_from?: unknown }[]; resources: { limits: Record<string, string>; requests?: Record<string, string> }; security_context?: { run_as_group?: string }; startup_probe?: unknown; liveness_probe?: unknown; readiness_probe?: { http_get?: { path: string; port: string } }; volume_mount: { name: string; mount_path: string; read_only?: boolean }[] }[];
  volume: { name: string; empty_dir?: { medium?: string }; host_path?: { path?: string } }[];
}

interface DeploymentSpec {
  progress_deadline_seconds?: number;
  template: { spec: Pod };
}

const deploymentOf = (build: (scope: Construct) => unknown): DeploymentSpec => {
  const synthed = JSON.parse(Testing.synthScope((scope) => { build(scope); })) as { resource: { kubernetes_deployment: Record<string, { spec: DeploymentSpec }> } };
  const deployment = Object.values(synthed.resource.kubernetes_deployment)[0];
  if (!deployment) throw new Error("no deployment was synthesized");
  return deployment.spec;
};

const podOf = (build: (scope: Construct) => unknown): Pod => deploymentOf(build).template.spec;

const VLLM_MODEL = "Qwen/Qwen2.5-0.5B-Instruct";
const TABBY_MODEL = "turboderp/Qwen3-27B-exl3";

beforeEach(() => { vi.stubEnv("APP_SERVICE_TYPE", "NodePort"); });
afterEach(() => { vi.unstubAllEnvs(); });

describe("TabbyAPI's memory", () => {
  it("is refused when neither the model's size nor the memory to give it is known", () => {
    expect(() => podOf((scope) => new TabbyApiApp(scope, "app", { image: "ghcr.io/theroyallab/tabbyapi:latest", gpuCount: 1, model: TABBY_MODEL }))).toThrow("TabbyAPI's memory cannot be sized: neither the model's size nor a memory limit and shared memory were given");
  });

  it("is sized from the model, or taken as given", () => {
    const sized = podOf((scope) => new TabbyApiApp(scope, "app", { image: "ghcr.io/theroyallab/tabbyapi:latest", gpuCount: 1, model: TABBY_MODEL, modelSizeBytes: 20e9, maxSeqLen: 4096 }));
    expect(sized.container[0]?.resources.limits.memory).toBe("35G");
    const given = podOf((scope) => new TabbyApiApp(scope, "app", { image: "ghcr.io/theroyallab/tabbyapi:latest", gpuCount: 1, model: TABBY_MODEL, memoryLimit: "48G", shmSize: "16Gi" }));
    expect(given.container[0]?.resources.limits.memory).toBe("48G");
  });
});

describe("a GPU model server's pod", () => {
  it("on AMD keeps its own network and IPC, sharing memory between its workers through its own memory-backed /dev/shm, and may trace", () => {
    const pod = podOf((scope) => new VllmApp(scope, "app", { image: "vllm/vllm-openai-rocm:v0.32.0", gpuVendor: "amd", gpuResource: "amd.com/gpu-ai-pro-r9700", gpuCount: 1, model: VLLM_MODEL }));
    expect(pod.host_network).toBeUndefined();
    expect(pod.host_ipc).toBeUndefined();
    const shm = pod.container[0]?.volume_mount.find((mount) => mount.mount_path === "/dev/shm");
    expect(pod.volume.find((volume) => volume.name === shm?.name)?.empty_dir?.medium).toBe("Memory");
    expect(pod.runtime_class_name).toBeUndefined();
    expect(pod.container[0]?.security_context?.run_as_group).toBe("44");
    expect(pod.container[0]?.resources.limits).toMatchObject({ "amd.com/gpu-ai-pro-r9700": "1" });
    expect(pod.container[0]?.resources.requests).toMatchObject({ "amd.com/gpu-ai-pro-r9700": "1" });
    expect(Object.keys(pod.container[0]?.resources.limits ?? {})).not.toContain("amd.com/gpu");
  });

  it("asks for the GPU resource it is told, the one the device plugin offers the machine's cards under, and is told one", () => {
    expect(() => podOf((scope) => new VllmApp(scope, "app", { image: "vllm/vllm-openai-rocm:v0.32.0", gpuVendor: "amd", gpuCount: 1, model: VLLM_MODEL }))).toThrow("vLLM on 1 GPU needs to be told the resource its device plugin offers them under");
  });

  it("is given its NVIDIA GPUs through CDI, with no runtime class, and keeps its own network", () => {
    const pod = podOf((scope) => new VllmApp(scope, "app", { image: "vllm/vllm-openai:v0.32.0", gpuVendor: "nvidia", gpuResource: "nvidia.com/gpu", gpuCount: 2, model: VLLM_MODEL }));
    expect(pod.runtime_class_name).toBeUndefined();
    expect(pod.host_network).toBeUndefined();
    expect(pod.container[0]?.resources.limits["nvidia.com/gpu"]).toBe("2");
  });

  it("serves vLLM with only the options its pinned version takes: the device comes from the image, never --device", () => {
    for (const [vendor, image, gpuResource] of [["nvidia", "vllm/vllm-openai:v0.32.0", "nvidia.com/gpu"], ["amd", "vllm/vllm-openai-rocm:v0.32.0", "amd.com/gpu-rx-7900-xtx"]] as const) {
      const serve = podOf((scope) => new VllmApp(scope, "app", { image, gpuVendor: vendor, gpuResource, gpuCount: 2, model: VLLM_MODEL, maxModelLen: 4096, gpuMemUtil: 0.5 })).container[0]?.args?.[0] ?? "";
      expect(serve).toMatch(/^vllm serve /);
      expect(serve).not.toMatch(/--device\b(?!-)/);
      expect(serve).toContain("--tensor-parallel-size 2");
      expect(serve).toContain("--max-model-len 4096");
      expect(serve).toContain("--gpu-memory-utilization 0.5");
    }
  });

  it("refuses to serve a model on CPU: vLLM and TabbyAPI take 1 GPU or more", () => {
    expect(() => podOf((scope) => new VllmApp(scope, "app", { image: "vllm/vllm-openai:v0.32.0", gpuVendor: "nvidia", gpuCount: 0, model: VLLM_MODEL }))).toThrow("Koala runs no model on CPU");
    expect(() => podOf((scope) => new TabbyApiApp(scope, "app", { image: "ghcr.io/theroyallab/tabbyapi:latest", gpuCount: 0, model: TABBY_MODEL, modelSizeBytes: 20e9 }))).toThrow("Koala runs no model on CPU");
  });

  it("serves only the model it is told: vLLM and TabbyAPI pick none of their own", () => {
    for (const model of [undefined, "", "  "]) {
      expect(() => podOf((scope) => new VllmApp(scope, "app", { image: "vllm/vllm-openai:v0.32.0", gpuVendor: "nvidia", gpuResource: "nvidia.com/gpu", gpuCount: 1, ...(model === undefined ? {} : { model }) }))).toThrow("vLLM needs to be told the model it serves");
      expect(() => podOf((scope) => new TabbyApiApp(scope, "app", { image: "ghcr.io/theroyallab/tabbyapi:latest", gpuCount: 1, modelSizeBytes: 20e9, ...(model === undefined ? {} : { model }) }))).toThrow("TabbyAPI needs to be told the model it serves");
    }
  });

  it("has no probe that kills TabbyAPI's slow first start: only readiness on its health, which gates traffic, while Koala's own watch judges a start that can never finish", () => {
    const pod = podOf((scope) => new TabbyApiApp(scope, "app", { image: "ghcr.io/theroyallab/tabbyapi:latest", gpuCount: 1, model: TABBY_MODEL, modelSizeBytes: 20e9 }));
    expect(pod.runtime_class_name).toBeUndefined();
    expect(pod.container[0]?.startup_probe).toBeUndefined();
    expect(pod.container[0]?.liveness_probe).toBeUndefined();
    expect(pod.container[0]?.readiness_probe?.http_get).toEqual({ path: "/health", port: "5000" });
  });

  it("loads TabbyAPI's model read-only from the cache folder Koala downloaded, without running a download step of its own", () => {
    const pod = podOf((scope) => new TabbyApiApp(scope, "app", { image: "ghcr.io/theroyallab/tabbyapi:latest", gpuCount: 1, model: TABBY_MODEL, revision: "4.0bpw", modelSizeBytes: 20e9, cachePvc: "my-cache" }));
    const container = pod.container[0]!;
    const command = container.args?.[0] ?? "";
    expect(command).toContain("exec python3 main.py --host 0.0.0.0");
    expect(command).not.toContain("main.py download");
    expect(command).not.toContain(".complete");
    expect(command).not.toContain("rm -rf");
    expect(container.env).toContainEqual({ name: "TABBY_MODEL_MODEL_DIR", value: "/app/models" });
    expect(container.env).toContainEqual({ name: "TABBY_MODEL_MODEL_NAME", value: "turboderp-qwen3-27b-exl3-4-0bpw" });
    expect(container.volume_mount).toContainEqual({ name: "model-cache", mount_path: "/app/models", read_only: true });
    expect(pod.volume.find((volume) => volume.name === "model-cache")?.host_path?.path).toBe("/var/lib/rancher/my-cache");
  });

  it("sets no progress deadline on vLLM, TabbyAPI, or Radiance Deployments, since Koala's own watch judges their start", () => {
    const vllm = deploymentOf((scope) => new VllmApp(scope, "app", { image: "vllm/vllm-openai:v0.32.0", gpuVendor: "nvidia", gpuResource: "nvidia.com/gpu", gpuCount: 1, model: VLLM_MODEL }));
    const tabby = deploymentOf((scope) => new TabbyApiApp(scope, "app", { image: "ghcr.io/theroyallab/tabbyapi:latest", gpuCount: 1, model: TABBY_MODEL, modelSizeBytes: 20e9 }));
    const radiance = deploymentOf((scope) => new RadianceApp(scope, "app", { image: "stilldeadcode/radiance:2.10.0", namespace: "llama", gpuCount: 1, gpuResource: "amd.com/gpu-ai-pro-r9700", model: "StillDeadcode/minicpm5-2b-iq8r", file: "minicpm5-2b-iq8r.rad", apiKey: "the-key" }));
    expect(vllm.progress_deadline_seconds).toBeUndefined();
    expect(tabby.progress_deadline_seconds).toBeUndefined();
    expect(radiance.progress_deadline_seconds).toBeUndefined();
  });
});
