import { describe, expect, it } from "vitest";
import { TerraformStack, Testing } from "cdktf";
import { OdooNativeApp, ODOO_IMAGE } from "./odoo-native.js";
import { ODOO_DATABASE_SETUP } from "../lib/odoo-database.js";

const PASSWORDS = { dbPassword: "pg-made-for-this-deploy", adminPassword: "admin-made-for-this-deploy" };

interface OdooContainer {
  name: string;
  image?: string;
  command?: string[];
  env?: { name: string }[];
  resources?: { requests?: { memory?: string } };
  volume_mount?: { name: string; mount_path: string }[];
}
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
        ...PASSWORDS,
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

  it("makes Odoo's database in the app's own setup step before Odoo starts, with or without Koala's sign-in, keeping its files where Odoo then serves them", () => {
    for (const signIn of [undefined, { secretName: "odoo-sign-in", secretData: { KOALA_OIDC_CLIENT_ID: "c" }, env: [{ name: "KOALA_OIDC_CLIENT_ID", secretKey: "KOALA_OIDC_CLIENT_ID" }], mounts: [], afterReady: [{ kind: "exec" as const, container: "odoo", command: ["koala-sign-in-setup"] }] }]) {
      const synthed = JSON.parse(synth((stack) => { new OdooNativeApp(stack, "odoo", { namespace: "erp", serviceType: "ClusterIP", ...PASSWORDS, ...(signIn ? { signIn } : {}) }); })) as {
        resource: {
          kubernetes_deployment: Record<string, { metadata: { name: string }; spec: { template: { spec: { container: OdooContainer[]; init_container?: OdooContainer[]; volume?: { name: string; persistent_volume_claim?: { claim_name: string } }[] } } } }>;
          kubernetes_persistent_volume_claim: Record<string, { metadata: { name: string } }>;
        };
      };
      const pod = Object.values(synthed.resource.kubernetes_deployment).find((entry) => entry.metadata.name === "odoo")!.spec.template.spec;
      const odoo = pod.container.find((container) => container.name === "odoo")!;
      const database = (pod.init_container ?? []).find((container) => container.name === "database");
      expect(database?.image).toBe(ODOO_IMAGE);
      expect(database?.command).toEqual([...ODOO_DATABASE_SETUP]);
      expect(database?.resources?.requests?.memory).toBeTruthy();
      expect(database?.env?.map((entry) => entry.name)).toEqual(["PGHOST", "PGPORT", "PGUSER", "PGDATABASE", "PGPASSWORD", "KOALA_ODOO_ADMIN_PASSWORD"]);
      expect(odoo.env?.map((entry) => entry.name)).not.toContain("KOALA_ODOO_ADMIN_PASSWORD");
      expect(JSON.stringify(database)).not.toContain("KOALA_OIDC");
      const claim = Object.entries(synthed.resource.kubernetes_persistent_volume_claim).find(([, entry]) => entry.metadata.name === "odoo-filestore")?.[0];
      expect(claim).toBeDefined();
      const filestore = pod.volume?.find((volume) => volume.persistent_volume_claim?.claim_name === `\${kubernetes_persistent_volume_claim.${claim}.metadata[0].name}`);
      expect(filestore).toBeDefined();
      for (const container of [odoo, database!]) expect(container.volume_mount).toContainEqual(expect.objectContaining({ name: filestore!.name, mount_path: "/var/lib/odoo" }));
    }
  });

  it("keeps Odoo's Postgres and administrator passwords, given per deploy, in a Secret every pod reads by reference, never in a pod's spec", () => {
    const synthed = JSON.parse(synth((stack) => { new OdooNativeApp(stack, "odoo", { namespace: "erp", serviceType: "ClusterIP", ...PASSWORDS }); })) as {
      resource: {
        kubernetes_secret: Record<string, { metadata: { name: string }; data: Record<string, string> }>;
        kubernetes_deployment: Record<string, { metadata: { name: string }; spec: unknown }>;
      };
    };
    const [key, secret] = Object.entries(synthed.resource.kubernetes_secret).find(([, entry]) => entry.metadata.name === "odoo-credentials") ?? [];
    expect(secret?.data).toEqual({ "postgres-password": PASSWORDS.dbPassword, "admin-password": PASSWORDS.adminPassword });
    const pods = JSON.stringify(Object.values(synthed.resource.kubernetes_deployment));
    expect(pods).not.toContain(PASSWORDS.dbPassword);
    expect(pods).not.toContain(PASSWORDS.adminPassword);
    expect(pods.split(`kubernetes_secret.${key}.metadata[0].name`).length - 1).toBe(4);
  });

  it("refuses to make Odoo without the passwords its deploy generated, naming each", () => {
    expect(() => synth((stack) => { new OdooNativeApp(stack, "odoo", { namespace: "erp", serviceType: "ClusterIP", dbPassword: "", adminPassword: PASSWORDS.adminPassword }); })).toThrow("Odoo needs the Postgres password its deploy generated");
    expect(() => synth((stack) => { new OdooNativeApp(stack, "odoo", { namespace: "erp", serviceType: "ClusterIP", dbPassword: PASSWORDS.dbPassword, adminPassword: "" }); })).toThrow("Odoo needs the administrator password its deploy generated");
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
