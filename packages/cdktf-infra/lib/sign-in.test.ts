import { describe, expect, it } from "vitest";
import { TerraformStack, Testing } from "cdktf";
import { AppDeployment } from "./app-deployment.js";
import { SignIn, signInBundleFrom, type SignInBundle } from "./sign-in.js";

const bundle: SignInBundle = {
  secretName: "odoo-sign-in",
  secretData: {
    KOALA_OIDC_CLIENT_ID: "cid-1",
    KOALA_OIDC_CLIENT_SECRET: "sec-1",
    "file-0-manifest": "{'name': 'Koala OIDC'}",
    "file-1-init": "from . import models",
    "file-2-seed": "config: true",
  },
  env: [
    { name: "KOALA_OIDC_CLIENT_ID", secretKey: "KOALA_OIDC_CLIENT_ID" },
    { name: "KOALA_OIDC_CLIENT_SECRET", secretKey: "KOALA_OIDC_CLIENT_SECRET" },
    { name: "STATIC_FLAG", value: "on" },
  ],
  mounts: [
    { secretKey: "file-0-manifest", path: "/mnt/extra-addons/koala_oidc/__manifest__.py", mode: "mount" },
    { secretKey: "file-1-init", path: "/mnt/extra-addons/koala_oidc/__init__.py", mode: "mount" },
    { secretKey: "file-2-seed", path: "/etc/app/settings.yaml", mode: "seed" },
  ],
};

describe("CDKTF SignIn helper", () => {
  it("parses APP_SIGN_IN_JSON and rejects invalid shapes", () => {
    expect(signInBundleFrom(bundle)).toEqual(bundle);
    expect(() => signInBundleFrom({ secretName: "" })).toThrow(/secretName/);
  });

  it("creates one Secret, wires secretKeyRef env vars, groups directory mounts read-only, and seeds writable files via initContainer", () => {
    const app = Testing.app();
    const stack = new TerraformStack(app, "test");
    const podSpec = {
      container: [{ name: "odoo", image: "odoo:20", env: [{ name: "HOST", value: "db" }] }],
    };
    SignIn.apply(stack, "shop", podSpec, bundle, "odoo");
    new AppDeployment(stack, "dep", {
      metadata: { name: "odoo", namespace: "shop" },
      spec: { selector: { matchLabels: { app: "odoo" } }, template: { metadata: { labels: { app: "odoo" } }, spec: podSpec } },
    });
    const out = Testing.synth(stack);
    expect(out).toContain("odoo-sign-in");
    expect(out).toContain("KOALA_OIDC_CLIENT_SECRET");
    expect(out).toContain("secret_key_ref");
    expect(out).toContain("/mnt/extra-addons/koala_oidc");
    expect(out).toContain("__manifest__.py");
    expect(out).toContain("__init__.py");
    expect(out).toContain("seed-sign-in-1");
    expect(out).toContain("/etc/app");
  });
});
