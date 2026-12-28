import { Testing } from "cdktf";
import { describe, expect, it } from "vitest";
import { parse } from "yaml";
import { probeTarget } from "../lib/app-probe.js";
import { BlackboxExporterStack } from "./blackbox-exporter.js";
import { NextcloudNativeApp } from "./nextcloud-native.js";

const synthesized = (build: (scope: never) => unknown): Record<string, Record<string, Record<string, unknown>>> =>
  (JSON.parse(Testing.synthScope((scope) => { build(scope as never); })) as { resource: Record<string, Record<string, Record<string, unknown>>> }).resource;

describe("whether an app answers, as its health is asked", () => {
  it("takes the app's own first answer, a page or a way to sign in, and never follows it to root, which refuses a visitor it does not know", () => {
    const [release] = Object.values(synthesized((scope) => new BlackboxExporterStack(scope, "blackbox")).helm_release!);
    const { config } = parse((release as { values: string[] }).values[0]!) as { config: { modules: { http_2xx: { http: { follow_redirects: boolean; valid_status_codes: number[] } } } } };
    const { follow_redirects, valid_status_codes } = config.modules.http_2xx.http;
    expect(follow_redirects).toBe(false);
    expect(valid_status_codes).toEqual([200, 201, 202, 203, 204, 206, 301, 302, 303, 307, 308]);
  });

  it("asks Nextcloud by a name it trusts, so a running one is never said not to answer", () => {
    const made = synthesized((scope) => new NextcloudNativeApp(scope, "cloud", { namespace: "cloud-1a2b", serviceType: "ClusterIP" }));
    const asked = probeTarget({ serviceName: "nextcloud", namespace: "cloud-1a2b", servicePort: 80 }).replace(/:80$/, "");
    const [probe] = Object.values(made.kubernetes_manifest!) as { manifest: { spec: { targets: { staticConfig: { static: string[] } } } } }[];
    expect(probe!.manifest.spec.targets.staticConfig.static.map((target) => target.replace(/\$\{kubernetes_namespace\.[^}]+\}/, "cloud-1a2b"))).toEqual([`${asked}:80`]);
    const trusted = /"name":"NEXTCLOUD_TRUSTED_DOMAINS","value":"([^"]*)"/.exec(JSON.stringify(made.kubernetes_deployment))?.[1];
    expect(trusted?.split(" ")).toEqual(["nextcloud", "localhost", asked]);
  });
});
