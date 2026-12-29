import { spawnSync } from "node:child_process";
import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { ODOO_DB_IMAGE } from "./constructs/odoo-native.js";
import { ODOO_IMAGE } from "./lib/odoo-database.js";

const HERE = import.meta.dirname;
const TSX = join(HERE, "..", "..", "node_modules", ".bin", "tsx");
const home = mkdtempSync(join(tmpdir(), "app-stack-"));
const kubeconfig = join(home, "kubeconfig");
writeFileSync(kubeconfig, "apiVersion: v1\n");

afterAll(() => rmSync(home, { recursive: true, force: true }));

let runs = 0;
function synth(env: Record<string, string>): { status: number | null; said: string; stack: string } {
  const out = join(home, `out-${runs++}`);
  const run = spawnSync(TSX, ["main.ts"], {
    cwd: HERE,
    encoding: "utf8",
    env: { PATH: process.env.PATH ?? "", HOME: home, STACK_TYPE: "app", KUBECONFIG: kubeconfig, CDKTF_OUTDIR: out, APP_SERVICE_TYPE: "ClusterIP", DEPLOYMENT_NAME: "shop", ...env },
  });
  const stacks = join(out, "stacks");
  let stack = "";
  try {
    for (const name of readdirSync(stacks)) stack += readFileSync(join(stacks, name, "cdk.tf.json"), "utf8");
  } catch (missing) {
    if ((missing as NodeJS.ErrnoException).code !== "ENOENT") throw missing;
  }
  return { status: run.status, said: `${run.stdout}${run.stderr}`, stack };
}

describe("the app stack deploys each app type one way", () => {
  it("deploys Odoo only through its own construct, on its pinned images, whatever strategy is asked", () => {
    for (const strategy of ["native", "helm"]) {
      const odoo = synth({ APP_TYPE: "odoo", DEPLOYMENT_STRATEGY: strategy, ODOO_DB_PASSWORD: "pg-generated", ODOO_ADMIN_PASSWORD: "admin-generated" });
      expect(odoo.status, odoo.said).toBe(0);
      expect(odoo.stack).toContain(ODOO_IMAGE);
      expect(odoo.stack).toContain(ODOO_DB_IMAGE);
      expect(odoo.stack).not.toContain("helm_release");
      expect(odoo.stack).not.toContain("bitnami");
    }
  });

  it("refuses an app type it has no construct for, naming it, rather than deploying Odoo in its place", () => {
    for (const strategy of ["native", "helm"]) {
      const unknown = synth({ APP_TYPE: "spreadsheet", DEPLOYMENT_STRATEGY: strategy });
      expect(unknown.status).not.toBe(0);
      expect(unknown.said).toContain("no app type spreadsheet");
      expect(unknown.stack).toBe("");
    }
  });

  it("stops, naming APP_TYPE, when it is not told which app it deploys", () => {
    const untold = synth({ DEPLOYMENT_STRATEGY: "native" });
    expect(untold.status).not.toBe(0);
    expect(untold.said).toContain("APP_TYPE");
    expect(untold.stack).toBe("");
  });

  it("synthesises only its cluster's providers for a destroy, whatever the app, since a destroy removes what the state holds", () => {
    for (const appType of ["odoo", "minio", "someones-own-spec"]) {
      const destroy = synth({ APP_TYPE: appType, DEPLOYMENT_STRATEGY: "native", APP_STACK_PURPOSE: "destroy" });
      expect(destroy.status, destroy.said).toBe(0);
      const stack = JSON.parse(destroy.stack) as { provider: Record<string, unknown>; resource?: Record<string, unknown> };
      expect(Object.keys(stack.provider).sort()).toEqual(["helm", "kubernetes"]);
      expect(stack.resource ?? {}).toEqual({});
    }
  });

  it("refuses a purpose it does not know, naming it", () => {
    const odd = synth({ APP_TYPE: "odoo", DEPLOYMENT_STRATEGY: "native", APP_STACK_PURPOSE: "inspect" });
    expect(odd.status).not.toBe(0);
    expect(odd.said).toContain("APP_STACK_PURPOSE is inspect");
  });
});
