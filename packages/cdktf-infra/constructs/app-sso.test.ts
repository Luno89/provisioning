import { describe, expect, it } from "vitest";
import { TerraformStack, Testing } from "cdktf";
import { OdooNativeApp } from "./odoo-native.js";
import { OpenWebUiApp } from "./open-webui.js";
import { NavidromeNativeApp } from "./navidrome-native.js";
import { PrometheusApp } from "./prometheus.js";
import { MinioNativeApp } from "./minio-native.js";

const synth = (build: (stack: TerraformStack) => void): string => {
  const app = Testing.app();
  const stack = new TerraformStack(app, "test");
  build(stack);
  return Testing.synth(stack);
};

describe("per-app SSO synthesis", () => {
  it("applies the OIDC SignInBundle into OdooNativeApp with no trusted-header addon", () => {
    const out = synth((stack) => {
      new OdooNativeApp(stack, "odoo", {
        namespace: "erp",
        serviceType: "ClusterIP",
        signIn: {
          secretName: "odoo-sign-in",
          secretData: {
            KOALA_OIDC_CLIENT_ID: "app-sso-1",
            KOALA_OIDC_CLIENT_SECRET: "sec-123",
            "file-0-manifest": "{'name': 'Koala OIDC'}",
          },
          env: [
            { name: "KOALA_OIDC_CLIENT_ID", secretKey: "KOALA_OIDC_CLIENT_ID" },
            { name: "KOALA_OIDC_CLIENT_SECRET", secretKey: "KOALA_OIDC_CLIENT_SECRET" },
          ],
          mounts: [
            { secretKey: "file-0-manifest", path: "/mnt/extra-addons/koala_oidc/__manifest__.py", mode: "mount" },
          ],
        },
      });
    });
    expect(out).toContain("--proxy-mode");
    expect(out).toContain("--http-interface=0.0.0.0");
    expect(out).toContain("odoo-sign-in");
    expect(out).toContain("KOALA_OIDC_CLIENT_SECRET");
    expect(out).toContain("/mnt/extra-addons/koala_oidc");
    expect(out).not.toContain("koala_edge_auth");
    expect(out).not.toContain("KOALA_EDGE_TOKEN");
    expect(out).not.toContain("install_edge_auth_hook");
  });

  it("leaves sign-in to Open WebUI, Navidrome and Grafana themselves, with no trusted header whatever the stack is given", () => {
    const given = { serviceType: "ClusterIP", edgeAuthEnabled: true };
    const outs = [
      synth((stack) => { new OpenWebUiApp(stack, "w", given); }),
      synth((stack) => { new NavidromeNativeApp(stack, "n", given); }),
      synth((stack) => { new PrometheusApp(stack, "p", given); }),
    ];
    for (const out of outs) {
      expect(out).not.toContain("X-Koala");
      expect(out).not.toContain("WEBUI_AUTH_TRUSTED");
      expect(out).not.toContain("ND_EXTAUTH");
      expect(out).not.toContain("auth\\\\.proxy");
    }
  });

  it("configures OIDC in MinioNativeApp", () => {
    const minioOidc = synth((stack) => {
      new MinioNativeApp(stack, "m1", {
        serviceType: "ClusterIP",
        oidc: {
          configUrl: "https://root.example.com/oidc/.well-known/openid-configuration",
          clientId: "cid",
          clientSecret: "csec",
          redirectUri: "https://minio.example.com/oauth_callback",
        },
      });
    });
    expect(minioOidc).toContain("MINIO_IDENTITY_OPENID_CONFIG_URL");
    expect(minioOidc).toContain("MINIO_IDENTITY_OPENID_CLIENT_ID");
    expect(minioOidc).toContain("oidc_client_secret");
  });
});
