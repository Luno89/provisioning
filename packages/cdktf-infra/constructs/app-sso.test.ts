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
  it("mounts koala_edge_auth addon and optional KOALA_EDGE_TOKEN secret into OdooNativeApp", () => {
    const out = synth((stack) => {
      new OdooNativeApp(stack, "odoo", { namespace: "erp", serviceType: "ClusterIP", edgeAuthSecret: "tok-123" });
    });
    expect(out).toContain("--load=base,web,koala_edge_auth");
    expect(out).toContain("--proxy-mode");
    expect(out).toContain("/mnt/extra-addons/koala_edge_auth");
    expect(out).toContain("koala-edge-auth");
    expect(out).toContain("KOALA_EDGE_TOKEN");
    expect(out).toContain("install_edge_auth_hook");
  });

  it("injects trusted-header SSO env vars into OpenWebUiApp and NavidromeNativeApp only when enabled", () => {
    const webuiOn = synth((stack) => { new OpenWebUiApp(stack, "w1", { serviceType: "ClusterIP", edgeAuthEnabled: true }); });
    const webuiOff = synth((stack) => { new OpenWebUiApp(stack, "w2", { serviceType: "ClusterIP", edgeAuthEnabled: false }); });
    expect(webuiOn).toContain("WEBUI_AUTH_TRUSTED_EMAIL_HEADER");
    expect(webuiOn).toContain("X-Koala-Email");
    expect(webuiOff).not.toContain("WEBUI_AUTH_TRUSTED_EMAIL_HEADER");

    const naviOn = synth((stack) => { new NavidromeNativeApp(stack, "n1", { serviceType: "ClusterIP", edgeAuthEnabled: true }); });
    const naviOff = synth((stack) => { new NavidromeNativeApp(stack, "n2", { serviceType: "ClusterIP", edgeAuthEnabled: false }); });
    expect(naviOn).toContain("ND_EXTAUTH_USERHEADER");
    expect(naviOff).not.toContain("ND_EXTAUTH_USERHEADER");
  });

  it("configures Grafana auth.proxy in PrometheusApp and OIDC in MinioNativeApp", () => {
    const promOn = synth((stack) => { new PrometheusApp(stack, "p1", { serviceType: "ClusterIP", edgeAuthEnabled: true }); });
    const promOff = synth((stack) => { new PrometheusApp(stack, "p2", { serviceType: "ClusterIP", edgeAuthEnabled: false }); });
    expect(promOn).toContain("auth\\\\.proxy.enabled");
    expect(promOff).not.toContain("auth\\\\.proxy.enabled");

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
