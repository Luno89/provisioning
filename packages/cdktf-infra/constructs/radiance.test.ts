import { Testing } from "cdktf";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { RadianceApp, type RadianceConfig } from "./radiance.js";
import { VllmApp } from "./vllm.js";

interface Container {
  image: string;
  args?: string[];
  env?: { name: string; value?: string; value_from?: { secret_key_ref?: { name: string; key: string } } }[];
  resources: { limits: Record<string, string>; requests?: Record<string, string> };
  security_context?: { seccomp_profile?: { type: string }; run_as_group?: string; capabilities?: { add?: string[] } };
  readiness_probe?: { http_get?: { path: string; port: string } };
  startup_probe?: unknown;
  liveness_probe?: unknown;
  volume_mount: { name: string; mount_path: string; read_only?: boolean }[];
}
interface Synthed {
  resource: {
    kubernetes_deployment: Record<string, { spec: { progress_deadline_seconds?: number; template: { spec: { container: Container[]; volume: { name: string; host_path?: { path: string }; config_map?: { name: string } }[] } } } }>;
    kubernetes_config_map?: Record<string, { data: Record<string, string> }>;
    kubernetes_secret?: Record<string, { data: Record<string, string> }>;
  };
}

const PINNED = "stilldeadcode/radiance:2.10.0@sha256:b2faff5c248335e575bbbec60327ccfa6848bce42ab2f016a3abe58795acfa44";
const GIVEN: RadianceConfig = { image: PINNED, namespace: "minicpm-1a2b", model: "StillDeadcode/minicpm5-2b-iq8r", file: "minicpm5-2b-iq8r.rad", gpuCount: 1, gpuResource: "amd.com/gpu-ai-pro-r9700", cachePvc: "/var/lib/rancher/radiance-model-cache", apiKey: "the-key", maxModelLen: 131072, kvCacheDtype: "bf16" };

const synth = (config: Partial<RadianceConfig> = {}): Synthed => JSON.parse(Testing.synthScope((scope) => { new RadianceApp(scope, "app", { ...GIVEN, ...config }); })) as Synthed;
const containerOf = (synthed: Synthed): Container => {
  const container = Object.values(synthed.resource.kubernetes_deployment)[0]?.spec.template.spec.container[0];
  if (!container) throw new Error("no container was synthesized");
  return container;
};
const configOf = (synthed: Synthed): Record<string, Record<string, unknown>> =>
  JSON.parse(Object.values(synthed.resource.kubernetes_config_map ?? {})[0]?.data["radiance.yaml"] ?? "{}") as Record<string, Record<string, unknown>>;

beforeEach(() => { vi.stubEnv("APP_SERVICE_TYPE", "NodePort"); });
afterEach(() => { vi.unstubAllEnvs(); });

describe("Radiance's pod", () => {
  it("runs the pinned image on the AMD card the device plugin offers, reading its settings from the file Koala writes", () => {
    const synthed = synth();
    const container = containerOf(synthed);
    expect(container.image).toBe(PINNED);
    expect(container.args).toEqual(["--config", "/etc/radiance/radiance.yaml"]);
    expect(container.resources.limits).toMatchObject({ "amd.com/gpu-ai-pro-r9700": "1" });
    expect(container.volume_mount).toContainEqual({ name: "radiance-config", mount_path: "/etc/radiance", read_only: true });
  });

  it("reads the model Koala downloaded from the machine's cache, read-only", () => {
    const synthed = synth();
    expect(containerOf(synthed).volume_mount).toContainEqual({ name: "model-cache", mount_path: "/models", read_only: true });
    const volumes = Object.values(synthed.resource.kubernetes_deployment)[0]?.spec.template.spec.volume ?? [];
    expect(volumes.find((volume) => volume.name === "model-cache")?.host_path?.path).toBe("/var/lib/rancher/radiance-model-cache");
  });

  it("serves one model under its Hugging Face name from the .rad file downloaded into a folder of its own, at the context planned, behind the key from its Secret, waiting on its load as long as Radiance allows", () => {
    const synthed = synth({ maxNumSeqs: 8, kvCacheDtype: "i8" });
    expect(configOf(synthed)).toEqual({
      server: { host: "::", port: 8000, "api-key-env": "RADIANCE_API_KEY" },
      scheduler: { "load-timeout": "999999999999h" },
      models: { "StillDeadcode/minicpm5-2b-iq8r": { model: "/models/stilldeadcode-minicpm5-2b-iq8r-minicpm5-2b-iq8r-rad/minicpm5-2b-iq8r.rad", tp: 1, "max-model-len": 131072, "kv-cache-dtype": "i8", "max-num-seqs": 8 } },
    });
    const key = containerOf(synthed).env?.find((entry) => entry.name === "RADIANCE_API_KEY");
    expect(key?.value).toBeUndefined();
    const secret = Object.values(synthed.resource.kubernetes_secret ?? {}).find((entry) => "RADIANCE_API_KEY" in entry.data);
    expect(secret?.data.RADIANCE_API_KEY).toBe("the-key");
    expect(key?.value_from?.secret_key_ref?.key).toBe("RADIANCE_API_KEY");
  });

  it("leaves Radiance's own sizing alone when nothing more was asked, and asks no context of a model that has none", () => {
    expect(configOf(synth()).models).toEqual({ "StillDeadcode/minicpm5-2b-iq8r": { model: "/models/stilldeadcode-minicpm5-2b-iq8r-minicpm5-2b-iq8r-rad/minicpm5-2b-iq8r.rad", tp: 1, "max-model-len": 131072, "kv-cache-dtype": "bf16" } });
    expect(configOf(synth({ model: "StillDeadcode/radiance-qwen-image-2.1-fp8", file: "qwen-image-2.1-fp8.rad", maxModelLen: undefined })).models).toEqual({
      "StillDeadcode/radiance-qwen-image-2.1-fp8": { model: "/models/stilldeadcode-radiance-qwen-image-2-1-fp8-qwen-image-2-1-fp8-rad/qwen-image-2.1-fp8.rad", tp: 1, "kv-cache-dtype": "bf16" },
    });
  });

  it("runs unconfined by seccomp and may lock memory, which only Radiance's pod may", () => {
    expect(containerOf(synth()).security_context).toEqual({ seccomp_profile: { type: "Unconfined" }, run_as_group: "44", capabilities: { add: ["IPC_LOCK"] } });
    const vllm = JSON.parse(Testing.synthScope((scope) => { new VllmApp(scope, "app", { image: "vllm/vllm-openai:v0.32.0", model: "meta-llama/Llama-3.2-3B-Instruct", gpuVendor: "nvidia", gpuResource: "nvidia.com/gpu", gpuCount: 1 }); })) as Synthed;
    expect(JSON.stringify(containerOf(vllm).security_context ?? {})).not.toContain("IPC_LOCK");
  });

  it("is ready when /health answers, with no startup probe, liveness probe, or progress deadline to judge a load that takes as long as it takes", () => {
    const synthed = synth();
    const deployment = Object.values(synthed.resource.kubernetes_deployment)[0]!;
    const container = containerOf(synthed);
    expect(deployment.spec.progress_deadline_seconds).toBeUndefined();
    expect(container.readiness_probe?.http_get).toEqual({ path: "/health", port: "8000" });
    expect(container.startup_probe).toBeUndefined();
    expect(container.liveness_probe).toBeUndefined();
  });

  it("is refused without the AMD GPUs, the resource they are offered under, its model or its key", () => {
    expect(() => synth({ gpuCount: 0 })).toThrow("Radiance needs to be told how many GPUs it uses, 1 or more: Koala runs no model on CPU");
    expect(() => synth({ gpuResource: undefined })).toThrow("Radiance on 1 GPU needs to be told the resource its device plugin offers them under");
    expect(() => synth({ model: "" })).toThrow("Radiance was given no model to serve");
    expect(() => synth({ model: "   " })).toThrow("Radiance was given no model to serve");
    expect(() => synth({ file: "" })).toThrow("Radiance was given no .rad file of StillDeadcode/minicpm5-2b-iq8r to serve");
    expect(() => synth({ file: "model.safetensors" })).toThrow("Radiance serves a .rad file, and was given model.safetensors");
    expect(() => synth({ apiKey: "" })).toThrow("Radiance was given no API key, and it refuses to serve without the one its settings name");
  });
});
