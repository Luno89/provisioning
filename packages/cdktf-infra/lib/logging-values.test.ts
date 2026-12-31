import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { LOGGING_NETWORK_POLICIES, LOKI_STORE, LOKI_VALUES } from "./logging-values.js";

interface Pin { kind: string; name: string; version: string; sha256?: string; source: string }
const pins = (JSON.parse(readFileSync(new URL("../../../dependencies.pins.json", import.meta.url), "utf8")) as { components: Pin[] }).components;
const store = pins.find((pin) => pin.kind === "image" && pin.name === "minio")!;
const pinned = `${store.source.replace(/:[^:/]+$/, "")}:${store.version}@sha256:${store.sha256}`;

const imageOf = (image: { repository: string; tag: string }) => `${image.repository}:${image.tag}`;

describe("the Loki Koala installs", () => {
  it("reports its use to nobody", () => {
    expect(LOKI_VALUES.loki.analytics).toEqual({ reporting_enabled: false });
  });
});

describe("the object store Loki keeps its chunks in", () => {
  it("runs the store build the pins file names, by its digest, for the store and the job that makes its buckets", () => {
    expect(store.sha256).toMatch(/^[0-9a-f]{64}$/);
    expect(imageOf(LOKI_VALUES.minio.image)).toBe(pinned);
    expect(imageOf(LOKI_VALUES.minio.mcImage)).toBe(pinned);
    expect(LOKI_STORE.image).toBe(pinned);
  });

  it("takes its root sign-in from the Secret Koala makes on the cluster, and keeps no password in the values", () => {
    expect(LOKI_VALUES.minio.existingSecret).toBe(LOKI_STORE.secret);
    expect(LOKI_VALUES.minio.users).toEqual([]);
    const text = JSON.stringify(LOKI_VALUES);
    expect(text).not.toMatch(/supersecretpassword|"secretKey"|root-user/);
  });

  it("is reached by Loki with that same sign-in, read from the Secret into Loki's environment and expanded into its storage config", () => {
    const { extraArgs, extraEnv } = LOKI_VALUES.singleBinary;
    expect(extraArgs).toContain("-config.expand-env=true");
    const fromSecret = Object.fromEntries(extraEnv.map((each) => [each.valueFrom.secretKeyRef.key, { env: each.name, secret: each.valueFrom.secretKeyRef.name }]));
    expect(Object.keys(fromSecret).sort()).toEqual(["rootPassword", "rootUser"]);
    expect(Object.values(fromSecret).map((each) => each.secret)).toEqual([LOKI_STORE.secret, LOKI_STORE.secret]);
    expect(LOKI_VALUES.minio.rootUser).toBe(`\${${fromSecret.rootUser!.env}}`);
    expect(LOKI_VALUES.minio.rootPassword).toBe(`\${${fromSecret.rootPassword!.env}}`);
  });

  it("answers only Loki itself, the job that makes its buckets and its own pods", () => {
    const store = Object.values(LOGGING_NETWORK_POLICIES).filter((policy) => policy.spec.podSelector.matchLabels.app === "minio");
    expect(store).toHaveLength(1);
    expect(store[0]!.metadata.namespace).toBe("monitoring");
    expect(store[0]!.spec.podSelector.matchLabels).toEqual({ app: "minio", release: "loki" });
    expect(store[0]!.spec.policyTypes).toEqual(["Ingress"]);
    expect(store[0]!.spec.ingress.flatMap((rule) => rule.from.map((peer) => peer.podSelector.matchLabels))).toEqual([
      { "app.kubernetes.io/instance": "loki", "app.kubernetes.io/component": "single-binary" },
      { app: "minio-job", release: "loki" },
      { app: "minio", release: "loki" },
    ]);
  });

  it("removes the user the chart used to make with its published password from a store made before, and fails its job on anything it cannot tell apart", () => {
    const commands = LOKI_VALUES.minio.customCommands.map((each) => each.command);
    expect(commands).toHaveLength(1);
    expect(commands[0]).toContain(`admin user info myminio ${LOKI_STORE.retiredUser} --json`);
    expect(commands[0]).toContain(`runCommand admin user remove myminio ${LOKI_STORE.retiredUser}`);
    expect(commands[0]).toContain("XMinioAdminNoSuchUser");
    expect(commands[0]).toContain("exit 1");
  });
});
