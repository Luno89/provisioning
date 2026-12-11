import { mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";

interface Synthesised { provider: Record<string, Array<{ config_path?: string; kubernetes?: { config_path?: string } }>> }

const homes: string[] = [];

afterEach(() => {
  vi.unstubAllEnvs();
  vi.resetModules();
  for (const home of homes.splice(0)) rmSync(home, { recursive: true, force: true });
});

async function clusterStacks(env: Record<string, string>): Promise<Record<string, Synthesised>> {
  const out = mkdtempSync(join(tmpdir(), "cluster-stacks-"));
  homes.push(out);
  for (const [name, value] of Object.entries({ STACK_TYPE: "cluster", CLUSTER_NAME: "desk", CLUSTER_EXISTING: "[]", CLUSTER_MONITORING: "crds", CLUSTER_INGRESS: "existing", CDKTF_OUTDIR: out, ...env })) vi.stubEnv(name, value);
  await import("./main.js");
  const stacks = join(out, "stacks");
  return Object.fromEntries(readdirSync(stacks).map((name) => [name, JSON.parse(readFileSync(join(stacks, name, "cdk.tf.json"), "utf8")) as Synthesised]));
}

describe("a cluster's stacks", () => {
  it("each reach the cluster through the kubeconfig in KUBECONFIG_PATH, by kubernetes and by helm", async () => {
    const stacks = await clusterStacks({ KUBECONFIG_PATH: "/clusters/desk.yaml" });
    expect(Object.keys(stacks).sort()).toEqual(["desk", "desk-observability"]);
    for (const stack of Object.values(stacks)) {
      expect(stack.provider.kubernetes?.[0]?.config_path).toBe("/clusters/desk.yaml");
      expect(stack.provider.helm?.[0]?.kubernetes?.config_path).toBe("/clusters/desk.yaml");
    }
  });

  it("are refused when no kubeconfig is named, saying which setting is missing", async () => {
    await expect(clusterStacks({ KUBECONFIG_PATH: "" })).rejects.toThrow("a stack reaches its cluster through the kubeconfig in KUBECONFIG_PATH, which is not set");
  });
});
