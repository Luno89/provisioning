import { Testing } from "cdktf";
import { describe, expect, it } from "vitest";
import { BlackboxExporterStack } from "./blackbox-exporter.js";
import { AgentMonitoringStack } from "./monitoring-agent.js";
import { MonitoringStack } from "./monitoring.js";
import { PrometheusApp } from "./prometheus.js";

type Releases = Record<string, { name: string; reuse_values?: boolean; set?: { name: string; value: string }[] }>;

const releasesOf = (build: (scope: never) => unknown): Releases =>
  (JSON.parse(Testing.synthScope((scope) => { build(scope as never); })) as { resource: { helm_release: Releases } }).resource.helm_release;

describe("upgrading a cluster's monitoring to a newer chart", () => {
  it("keeps the values a cluster's releases hold, so how long history is kept and where it is stored survive the upgrade", () => {
    const releases = [
      ...Object.values(releasesOf((scope) => new MonitoringStack(scope, "monitoring", new Set()))),
      ...Object.values(releasesOf((scope) => new AgentMonitoringStack(scope, "monitoring", { url: "http://koala/api/machines/metrics", tokenUrl: "https://koala.example/oidc/token", resource: "urn:koala:instance:inst-1" }, new Set()))),
      ...Object.values(releasesOf((scope) => new BlackboxExporterStack(scope, "blackbox"))),
    ];
    expect(releases.map((release) => [release.name, release.reuse_values]).sort()).toEqual([
      ["blackbox-exporter", true],
      ["blackbox-exporter", true],
      ["kube-prometheus-stack", true],
      ["kube-prometheus-stack", true],
    ]);
  });
});

describe("the Grafana Koala installs", () => {
  it("reports to nobody and asks nobody for newer versions, on a machine's monitoring and as an app alike", () => {
    const sets = [
      Object.values(releasesOf((scope) => new MonitoringStack(scope, "monitoring", new Set())))[0]!.set,
      Object.values(releasesOf((scope) => new PrometheusApp(scope, "app", { serviceType: "ClusterIP" })))[0]!.set,
    ];
    for (const set of sets) {
      expect(Object.fromEntries((set ?? []).filter((each) => each.name.includes("analytics")).map((each) => [each.name, each.value]))).toEqual({
        "grafana.grafana\\.ini.analytics.reporting_enabled": "false",
        "grafana.grafana\\.ini.analytics.check_for_updates": "false",
        "grafana.grafana\\.ini.analytics.check_for_plugin_updates": "false",
      });
    }
  });
});
