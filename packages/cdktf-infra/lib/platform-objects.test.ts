import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { objectsIn } from "./platform-objects.js";

interface Probed { spec: { template: { spec: { initContainers: Record<string, unknown>[]; containers: Record<string, unknown>[] } } } }

const read = (containers: string): Probed => {
  const file = join(mkdtempSync(join(tmpdir(), "koala-objects-")), "probed.yaml");
  writeFileSync(file, `apiVersion: apps/v1\nkind: Deployment\nmetadata: { name: probed, namespace: probed }\nspec:\n  template:\n    spec:\n${containers}`);
  return objectsIn(file)[0] as unknown as Probed;
};

describe("a manifest's probes, handed to Kubernetes as it reads them back", () => {
  it("names what Kubernetes fills in on each kind of probe, on every container, and keeps what the manifest says", () => {
    const pods = read([
      "      initContainers:",
      "        - name: seed",
      "          startupProbe: { exec: { command: [\"true\"] }, failureThreshold: 30 }",
      "      containers:",
      "        - name: web",
      "          livenessProbe: { httpGet: { port: 8080 }, timeoutSeconds: 5, successThreshold: 1 }",
      "          readinessProbe: { httpGet: { path: /ready, port: 8080, scheme: HTTPS }, periodSeconds: 2 }",
      "        - name: beside",
      "          readinessProbe: { tcpSocket: { port: 9000 } }",
      "",
    ].join("\n")).spec.template.spec;

    expect(pods.initContainers[0]!.startupProbe).toEqual({ exec: { command: ["true"] }, periodSeconds: 10, timeoutSeconds: 1, successThreshold: 1, failureThreshold: 30 });
    expect(pods.containers[0]!.livenessProbe).toEqual({ httpGet: { path: "/", port: 8080, scheme: "HTTP" }, periodSeconds: 10, timeoutSeconds: 5, successThreshold: 1, failureThreshold: 3 });
    expect(pods.containers[0]!.readinessProbe).toEqual({ httpGet: { path: "/ready", port: 8080, scheme: "HTTPS" }, periodSeconds: 2, timeoutSeconds: 1, successThreshold: 1, failureThreshold: 3 });
    expect(pods.containers[1]!.readinessProbe).toEqual({ tcpSocket: { port: 9000 }, periodSeconds: 10, timeoutSeconds: 1, successThreshold: 1, failureThreshold: 3 });
  });

  it("adds no probe to a container that has none", () => {
    expect(read("      containers:\n        - name: web\n          image: web\n").spec.template.spec.containers).toEqual([{ name: "web", image: "web" }]);
  });
});
