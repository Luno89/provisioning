import { Testing } from "cdktf";
import { afterEach, describe, expect, it, vi } from "vitest";
import { AppStack } from "./app-stack.js";
import { ODOO_DB_IMAGE } from "./constructs/odoo-native.js";
import { IMMICH_VOLUMES } from "./lib/immich-images.js";
import { ODOO_IMAGE } from "./lib/odoo-database.js";
import { NATIVE_VOLUMES } from "./lib/volume-sizes.js";

interface Synthesised {
  provider: Record<string, Array<{ config_path?: string; kubernetes?: { config_path?: string } }>>;
  resource?: Record<string, Record<string, { metadata?: { name?: string } }>>;
}

const stackFor = (env: Record<string, string>): Synthesised => {
  for (const [name, value] of Object.entries({ KUBECONFIG: "/clusters/desk.yaml", APP_SERVICE_TYPE: "ClusterIP", ...env })) vi.stubEnv(name, value);
  return JSON.parse(Testing.synth(new AppStack(Testing.app(), "app-desk-dep-1"))) as Synthesised;
};

afterEach(() => { vi.unstubAllEnvs(); });

const WORDPRESS_PASSWORDS = { WORDPRESS_DB_PASSWORD: "db-generated", WORDPRESS_DB_ROOT_PASSWORD: "root-generated" };
const ODOO_PASSWORDS = { ODOO_DB_PASSWORD: "pg-generated", ODOO_ADMIN_PASSWORD: "admin-generated" };

describe("an app's stack", () => {
  it("reaches its cluster through the kubeconfig it is given, and holds nothing else when it is synthesised to destroy", () => {
    const destroy = stackFor({ APP_TYPE: "odoo", APP_STACK_PURPOSE: "destroy" });
    expect(destroy.provider.kubernetes?.[0]?.config_path).toBe("/clusters/desk.yaml");
    expect(destroy.provider.helm?.[0]?.kubernetes?.config_path).toBe("/clusters/desk.yaml");
    expect(destroy.resource ?? {}).toEqual({});
  });

  it("gives Odoo the passwords its deploy generated, and stops naming the one it was not given", () => {
    const odoo = stackFor({ APP_TYPE: "odoo", DEPLOYMENT_NAME: "shop", ...ODOO_PASSWORDS }) as Synthesised & { resource: { kubernetes_secret: Record<string, { metadata: { name: string }; data: Record<string, string> }> } };
    expect(Object.values(odoo.resource.kubernetes_secret).find((secret) => secret.metadata.name === "odoo-credentials")?.data).toEqual({ "postgres-password": "pg-generated", "admin-password": "admin-generated" });
    vi.unstubAllEnvs();
    expect(() => stackFor({ APP_TYPE: "odoo", DEPLOYMENT_NAME: "shop", ODOO_ADMIN_PASSWORD: "admin-generated" })).toThrow("ODOO_DB_PASSWORD");
    vi.unstubAllEnvs();
    expect(() => stackFor({ APP_TYPE: "odoo", DEPLOYMENT_NAME: "shop", ODOO_DB_PASSWORD: "pg-generated" })).toThrow("ODOO_ADMIN_PASSWORD");
  });

  it("gives WordPress's database the passwords its deploy generated, and stops naming the one it was not given", () => {
    const blog = { APP_TYPE: "wordpress", DEPLOYMENT_STRATEGY: "native", DEPLOYMENT_NAME: "blog" };
    const wordpress = stackFor({ ...blog, ...WORDPRESS_PASSWORDS }) as Synthesised & { resource: { kubernetes_secret: Record<string, { metadata: { name: string }; data: Record<string, string> }> } };
    expect(Object.values(wordpress.resource.kubernetes_secret).find((secret) => secret.metadata.name === "wordpress-db-credentials")?.data).toEqual({ "mysql-password": "db-generated", "mysql-root-password": "root-generated" });
    vi.unstubAllEnvs();
    expect(() => stackFor({ ...blog, WORDPRESS_DB_ROOT_PASSWORD: "root-generated" })).toThrow("WORDPRESS_DB_PASSWORD");
    vi.unstubAllEnvs();
    expect(() => stackFor({ ...blog, WORDPRESS_DB_PASSWORD: "db-generated" })).toThrow("WORDPRESS_DB_ROOT_PASSWORD");
  });

  it("puts Odoo, on its pinned images, in the namespace named for its deployment", () => {
    const odoo = stackFor({ APP_TYPE: "odoo", DEPLOYMENT_NAME: "shop", ...ODOO_PASSWORDS });
    expect(Object.values(odoo.resource?.kubernetes_namespace ?? {}).map((namespace) => namespace.metadata?.name)).toEqual(["shop"]);
    const text = JSON.stringify(odoo);
    expect(text).toContain(ODOO_IMAGE);
    expect(text).toContain(ODOO_DB_IMAGE);
    expect(odoo.resource?.helm_release).toBeUndefined();
  });

  it("gives Immich's photos and database volumes the sizes it is told", () => {
    const immich = stackFor({ APP_TYPE: "immich", DEPLOYMENT_NAME: "photos", STORAGE_LIBRARY: "40Gi", STORAGE_DB: "7Gi", IMMICH_GPU: "none" }) as Synthesised & { resource: { kubernetes_persistent_volume_claim: Record<string, { metadata: { name: string }; spec: { resources: { requests: { storage: string } } } }> } };
    const sizes = Object.fromEntries(Object.values(immich.resource.kubernetes_persistent_volume_claim).map((claim) => [claim.metadata.name, claim.spec.resources.requests.storage]));
    expect(sizes).toEqual({ "immich-library-pvc": "40Gi", "immich-database-pvc": "7Gi", "immich-ml-cache-pvc": "10Gi" });
  });

  it("makes each volume the table of native volumes names, by the claim it names, at the size it gives or the one it is told, and no volume the table leaves out but the two Koala never resizes", () => {
    const tables: Record<string, Record<string, { claim: string; size: string }>> = { ...NATIVE_VOLUMES, immich: IMMICH_VOLUMES };
    const claimsOf = (appType: string, sizes: Record<string, string>) => {
      vi.unstubAllEnvs();
      const claims = stackFor({ APP_TYPE: appType, DEPLOYMENT_STRATEGY: "native", DEPLOYMENT_NAME: "app", IMMICH_GPU: "none", ...ODOO_PASSWORDS, ...WORDPRESS_PASSWORDS, ...sizes }).resource?.kubernetes_persistent_volume_claim ?? {};
      return Object.fromEntries((Object.values(claims) as { metadata: { name: string }; spec: { resources: { requests: { storage: string } } } }[]).map((claim) => [claim.metadata.name, claim.spec.resources.requests.storage]));
    };
    const neverResized: Record<string, Record<string, string>> = { odoo: { "odoo-filestore": "2Gi" }, immich: { "immich-ml-cache-pvc": "10Gi" } };
    expect(Object.keys(tables).sort()).toEqual(["immich", "nextcloud", "odoo", "palworld", "wordpress"]);
    for (const [appType, volumes] of Object.entries(tables)) {
      const asked = Object.keys(volumes).map((key, at) => ({ key, size: `${70 + at}Gi` }));
      expect(claimsOf(appType, {}), appType).toEqual({ ...neverResized[appType], ...Object.fromEntries(Object.values(volumes).map(({ claim, size }) => [claim, size])) });
      expect(claimsOf(appType, Object.fromEntries(asked.map(({ key, size }) => [`STORAGE_${key.toUpperCase()}`, size]))), appType)
        .toEqual({ ...neverResized[appType], ...Object.fromEntries(asked.map(({ key, size }) => [volumes[key]!.claim, size])) });
    }
  });

  it("refuses an app type it knows no chart for, naming it", () => {
    expect(() => stackFor({ APP_TYPE: "spreadsheet", DEPLOYMENT_STRATEGY: "helm" })).toThrow("the app stack knows no app type spreadsheet to deploy through a chart");
  });

  it("knows no MinIO to deploy, natively or through a chart, and still destroys one someone already runs", () => {
    expect(() => stackFor({ APP_TYPE: "minio", DEPLOYMENT_STRATEGY: "native", DEPLOYMENT_NAME: "files" })).toThrow("the app stack knows no app type minio to deploy natively");
    vi.unstubAllEnvs();
    expect(() => stackFor({ APP_TYPE: "minio", DEPLOYMENT_STRATEGY: "helm", DEPLOYMENT_NAME: "files" })).toThrow("the app stack knows no app type minio to deploy through a chart");
    vi.unstubAllEnvs();
    expect(stackFor({ APP_TYPE: "minio", APP_STACK_PURPOSE: "destroy" }).resource ?? {}).toEqual({});
  });

  it("deploys Navidrome only from the spec Koala keeps for it, never a second copy of its own, and still destroys one someone already runs", () => {
    expect(() => stackFor({ APP_TYPE: "navidrome", DEPLOYMENT_STRATEGY: "native", DEPLOYMENT_NAME: "music" })).toThrow("the app stack knows no app type navidrome to deploy natively");
    vi.unstubAllEnvs();
    expect(stackFor({ APP_TYPE: "navidrome", APP_STACK_PURPOSE: "destroy" }).resource ?? {}).toEqual({});
  });

  it("gives vLLM the GPUs it is told, of the vendor and under the resource it is told, on the image it is told", () => {
    const vllm = JSON.stringify(stackFor({ APP_TYPE: "vllm", VLLM_MODEL: "org/model", VLLM_GPU_COUNT: "2", VLLM_GPU_VENDOR: "amd", VLLM_GPU_RESOURCE: "amd.com/gpu-rx-7900-xtx", MODEL_IMAGE: "vllm/vllm-openai@sha256:abc" }));
    expect(vllm).toContain('"amd.com/gpu-rx-7900-xtx":"2"');
    expect(vllm).not.toContain('"amd.com/gpu":');
    expect(vllm).not.toContain("nvidia.com/gpu");
    expect(vllm).toContain("vllm/vllm-openai@sha256:abc");
  });

  it("refuses a model server whose GPU count is missing or not a whole number, naming the setting", () => {
    expect(() => stackFor({ APP_TYPE: "vllm", VLLM_MODEL: "org/model", MODEL_IMAGE: "vllm/vllm-openai@sha256:abc" })).toThrow("VLLM_GPU_COUNT must say how many GPUs the app uses, 0 for CPU only; it is undefined");
    expect(() => stackFor({ APP_TYPE: "tabbyapi", TABBYAPI_MODEL: "org/model", TABBYAPI_GPU_COUNT: "1.5", MODEL_IMAGE: "tabby@sha256:abc" })).toThrow('TABBYAPI_GPU_COUNT must say how many GPUs the app uses, 0 for CPU only; it is "1.5"');
  });

  it("refuses a GPU vendor it does not know, naming it", () => {
    expect(() => stackFor({ APP_TYPE: "vllm", VLLM_MODEL: "org/model", VLLM_GPU_COUNT: "1", VLLM_GPU_VENDOR: "intel", MODEL_IMAGE: "vllm/vllm-openai@sha256:abc" })).toThrow('VLLM_GPU_VENDOR must be nvidia or amd; it is "intel"');
  });

  it("refuses a model server told no image to run", () => {
    expect(() => stackFor({ APP_TYPE: "tabbyapi", TABBYAPI_MODEL: "org/model", TABBYAPI_GPU_COUNT: "1" })).toThrow("MODEL_IMAGE must name the image to run");
  });

  it("gives TabbyAPI its NVIDIA GPU, its image, and its downloaded model folder, with no Hugging Face token, download step, or progress deadline", () => {
    const tabby = JSON.stringify(stackFor({
      APP_TYPE: "tabbyapi",
      DEPLOYMENT_NAME: "tabby",
      TABBYAPI_MODEL: "turboderp/Qwen3-27B-exl3",
      TABBYAPI_REVISION: "4.0bpw",
      TABBYAPI_GPU_COUNT: "1",
      TABBYAPI_MODEL_SIZE_BYTES: "20000000000",
      HF_TOKEN: "hf_only_for_download_job",
      MODEL_IMAGE: "ghcr.io/theroyallab/tabbyapi@sha256:abc",
    }));
    expect(tabby).toContain('"nvidia.com/gpu":"1"');
    expect(tabby).toContain("ghcr.io/theroyallab/tabbyapi@sha256:abc");
    expect(tabby).toContain("turboderp-qwen3-27b-exl3-4-0bpw");
    expect(tabby).not.toContain("hf_only_for_download_job");
    expect(tabby).not.toContain("hf-token-secret");
    expect(tabby).not.toContain("HF_TOKEN");
    expect(tabby).not.toContain("main.py download");
    expect(tabby).not.toContain("progress_deadline_seconds");
  });

  it("runs Immich's machine learning on the image and GPU its owner picked, and stops naming a pick it was not told", () => {
    const rocm = JSON.stringify(stackFor({ APP_TYPE: "immich", DEPLOYMENT_NAME: "photos", IMMICH_GPU: "amd", IMMICH_GPU_RESOURCE: "amd.com/gpu-ai-pro-r9700" }));
    expect(rocm).toContain("immich-machine-learning:v3.4.2-rocm@sha256:");
    expect(rocm).toContain('"amd.com/gpu-ai-pro-r9700":"1"');
    vi.unstubAllEnvs();
    const cpu = JSON.stringify(stackFor({ APP_TYPE: "immich", DEPLOYMENT_NAME: "photos", IMMICH_GPU: "none", IMMICH_GPU_RESOURCE: "" }));
    expect(cpu).toContain("immich-machine-learning:v3.4.2@sha256:");
    expect(cpu).not.toContain("amd.com");
    vi.unstubAllEnvs();
    expect(() => stackFor({ APP_TYPE: "immich", DEPLOYMENT_NAME: "photos" })).toThrow('IMMICH_GPU must be none, nvidia or amd; it is undefined');
    vi.unstubAllEnvs();
    expect(() => stackFor({ APP_TYPE: "immich", DEPLOYMENT_NAME: "photos", IMMICH_GPU: "intel" })).toThrow('IMMICH_GPU must be none, nvidia or amd; it is "intel"');
  });

  it("gives Radiance its AMD card, its pinned image, its generated API key in a Secret and its planned context", () => {
    const radiance = JSON.stringify(stackFor({
      APP_TYPE: "radiance",
      DEPLOYMENT_NAME: "llama",
      RADIANCE_MODEL: "StillDeadcode/minicpm5-2b-iq8r",
      RADIANCE_FILE: "minicpm5-2b-iq8r.rad",
      RADIANCE_GPU_COUNT: "1",
      RADIANCE_GPU_RESOURCE: "amd.com/gpu-ai-pro-r9700",
      RADIANCE_API_KEY: "radiance-secret-key",
      RADIANCE_MAX_MODEL_LEN: "65536",
      RADIANCE_KV_CACHE_DTYPE: "i8",
      RADIANCE_MAX_NUM_SEQS: "8",
      MODEL_IMAGE: "stilldeadcode/radiance:2.10.0@sha256:abc",
    }));
    expect(radiance).toContain('"amd.com/gpu-ai-pro-r9700":"1"');
    expect(radiance).toContain("stilldeadcode/radiance:2.10.0@sha256:abc");
    expect(radiance).toContain("RADIANCE_API_KEY");
    expect(radiance).toContain("IPC_LOCK");
    expect(radiance).toContain('\\"max-model-len\\": 65536');
    expect(radiance).toContain('\\"kv-cache-dtype\\": \\"i8\\"');
    expect(radiance).toContain('\\"max-num-seqs\\": 8');
    expect(radiance).toContain('/models/stilldeadcode-minicpm5-2b-iq8r-minicpm5-2b-iq8r-rad/minicpm5-2b-iq8r.rad');
    vi.unstubAllEnvs();
    expect(() => stackFor({ APP_TYPE: "radiance", RADIANCE_MODEL: "org/m", RADIANCE_FILE: "m.rad", RADIANCE_GPU_COUNT: "1", RADIANCE_GPU_RESOURCE: "amd.com/gpu", MODEL_IMAGE: "stilldeadcode/radiance:2.10.0" })).toThrow("RADIANCE_API_KEY");
  });
});
