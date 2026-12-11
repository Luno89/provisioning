import { Testing } from "cdktf";
import { afterEach, describe, expect, it, vi } from "vitest";
import { AppStack } from "./app-stack.js";
import { ODOO_DB_IMAGE, ODOO_IMAGE } from "./constructs/odoo-native.js";

interface Synthesised {
  provider: Record<string, Array<{ config_path?: string; kubernetes?: { config_path?: string } }>>;
  resource?: Record<string, Record<string, { metadata?: { name?: string } }>>;
}

const stackFor = (env: Record<string, string>): Synthesised => {
  for (const [name, value] of Object.entries({ KUBECONFIG: "/clusters/desk.yaml", APP_SERVICE_TYPE: "ClusterIP", ...env })) vi.stubEnv(name, value);
  return JSON.parse(Testing.synth(new AppStack(Testing.app(), "app-desk-dep-1"))) as Synthesised;
};

afterEach(() => { vi.unstubAllEnvs(); });

describe("an app's stack", () => {
  it("reaches its cluster through the kubeconfig it is given, and holds nothing else when it is synthesised to destroy", () => {
    const destroy = stackFor({ APP_TYPE: "odoo", APP_STACK_PURPOSE: "destroy" });
    expect(destroy.provider.kubernetes?.[0]?.config_path).toBe("/clusters/desk.yaml");
    expect(destroy.provider.helm?.[0]?.kubernetes?.config_path).toBe("/clusters/desk.yaml");
    expect(destroy.resource ?? {}).toEqual({});
  });

  it("puts Odoo, on its pinned images, in the namespace named for its deployment", () => {
    const odoo = stackFor({ APP_TYPE: "odoo", DEPLOYMENT_NAME: "shop" });
    expect(Object.values(odoo.resource?.kubernetes_namespace ?? {}).map((namespace) => namespace.metadata?.name)).toEqual(["shop"]);
    const text = JSON.stringify(odoo);
    expect(text).toContain(ODOO_IMAGE);
    expect(text).toContain(ODOO_DB_IMAGE);
    expect(odoo.resource?.helm_release).toBeUndefined();
  });

  it("refuses an app type it knows no chart for, naming it", () => {
    expect(() => stackFor({ APP_TYPE: "spreadsheet", DEPLOYMENT_STRATEGY: "helm" })).toThrow("the app stack knows no app type spreadsheet to deploy through a chart");
  });
});
