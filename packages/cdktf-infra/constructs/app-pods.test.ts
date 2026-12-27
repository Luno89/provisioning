import { Testing } from "cdktf";
import type { Construct } from "constructs";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Crawl4aiNativeApp } from "./crawl4ai-native.js";
import { GitappApp } from "./gitapp.js";
import { HermesAgentApp } from "./hermes-agent.js";
import { HomeassistantNativeApp } from "./homeassistant-native.js";
import { ImmichNativeApp } from "./immich-native.js";
import { JellyfinNativeApp } from "./jellyfin-native.js";
import { KavitaNativeApp } from "./kavita-native.js";
import { NavidromeNativeApp } from "./navidrome-native.js";
import { NextcloudNativeApp } from "./nextcloud-native.js";
import { OdooNativeApp } from "./odoo-native.js";
import { OpenWebUiApp } from "./open-webui.js";
import { PalworldApp } from "./palworld.js";
import { PapraNativeApp } from "./papra-native.js";
import { PlexNativeApp } from "./plex-native.js";
import { RadianceApp } from "./radiance.js";
import { SearxngNativeApp } from "./searxng-native.js";
import { SpecApp } from "./spec-app.js";
import { TabbyApiApp } from "./tabbyapi.js";
import { VerdaccioNativeApp } from "./verdaccio-native.js";
import { VllmApp } from "./vllm.js";
import { WordPressApp } from "./wordpress.js";
import { WordPressNativeApp } from "./wordpress-native.js";

interface Container { name: string; security_context?: { privileged?: boolean }; resources?: { requests?: { memory?: string; cpu?: string } } }
interface Pod {
  host_network?: boolean;
  host_ipc?: boolean;
  service_account_name?: string;
  automount_service_account_token?: boolean;
  container?: Container[];
  init_container?: Container[];
  volume?: { name: string; host_path?: { path: string }; persistent_volume_claim?: { claim_name?: string } }[];
}

const MODEL_CACHE = "/var/lib/rancher/model-cache";

type Synthed = { metadata: { name: string }; spec: { strategy?: { type?: string }; template: { spec: Pod } } };

function deploymentsOf(build: (scope: Construct) => unknown): Synthed[] {
  const synthed = JSON.parse(Testing.synthScope((scope) => { build(scope); })) as { resource: { kubernetes_deployment?: Record<string, Synthed> } };
  return Object.values(synthed.resource.kubernetes_deployment ?? {});
}

function rightsProblems(build: (scope: Construct) => unknown, hostFolder?: string): string[] {
  const deployments = deploymentsOf(build);
  if (deployments.length === 0) return ["no pod was synthesized"];
  return deployments.flatMap(({ metadata, spec: { template: { spec: pod } } }) => [
    ...(pod.service_account_name === undefined ? [] : [`${metadata.name} runs as service account ${pod.service_account_name}`]),
    ...(pod.automount_service_account_token === false ? [] : [`${metadata.name} mounts a service account token`]),
    ...[...(pod.container ?? []), ...(pod.init_container ?? [])].filter((c) => c.security_context?.privileged).map((c) => `${metadata.name}'s ${c.name} is privileged`),
    ...(pod.volume ?? []).filter((v) => v.host_path && v.host_path.path !== hostFolder).map((v) => `${metadata.name} mounts the host's ${v.host_path!.path}`),
    ...(pod.host_network ? [`${metadata.name} shares the host's network`] : []),
    ...(pod.host_ipc ? [`${metadata.name} shares the host's IPC`] : []),
  ]);
}

beforeEach(() => { vi.stubEnv("APP_SERVICE_TYPE", "NodePort"); });
afterEach(() => { vi.unstubAllEnvs(); });

const apps: [string, (scope: Construct) => unknown][] = [
    ["Crawl4AI", (scope) => new Crawl4aiNativeApp(scope, "app", {})],
    ["a project's own app", (scope) => new GitappApp(scope, "app", { webRepo: "gitea-http.gitea.svc.cluster.local:3000/u/shop", webTag: "a".repeat(40) })],
    ["Hermes", (scope) => new HermesAgentApp(scope, "app", { dashboardAuthPassword: "p" })],
    ["Home Assistant", (scope) => new HomeassistantNativeApp(scope, "app", {})],
    ["Immich", (scope) => new ImmichNativeApp(scope, "app", { mlDevice: "cpu" })],
    ["Jellyfin", (scope) => new JellyfinNativeApp(scope, "app", {})],
    ["Kavita", (scope) => new KavitaNativeApp(scope, "app", {})],
    ["Navidrome", (scope) => new NavidromeNativeApp(scope, "app", {})],
    ["Nextcloud", (scope) => new NextcloudNativeApp(scope, "app", {})],
    ["Odoo", (scope) => new OdooNativeApp(scope, "app", { dbPassword: "pg", adminPassword: "admin" })],
    ["Open WebUI", (scope) => new OpenWebUiApp(scope, "app", {})],
    ["Palworld", (scope) => new PalworldApp(scope, "app", {})],
    ["Papra", (scope) => new PapraNativeApp(scope, "app", {})],
    ["Plex", (scope) => new PlexNativeApp(scope, "app", {})],
    ["SearXNG", (scope) => new SearxngNativeApp(scope, "app", {})],
    ["Verdaccio", (scope) => new VerdaccioNativeApp(scope, "app", {})],
    ["WordPress", (scope) => new WordPressNativeApp(scope, "app", { dbPassword: "db", dbRootPassword: "root" })],
    ["an app from a spec", (scope) => new SpecApp(scope, "app", { rendered: {
      namespace: { metadata: { name: "tei" } },
      pvcs: [],
      deployment: { metadata: { name: "tei", namespace: "tei" }, spec: { selector: { matchLabels: { app: "tei" } }, template: { metadata: { labels: { app: "tei" } }, spec: { container: [{ name: "tei", image: "tei:1" }] } } } },
      service: { metadata: { name: "tei", namespace: "tei" }, spec: { port: [{ port: 80 }] } },
    } })],
    ["an app from a spec a person opens", (scope) => new SpecApp(scope, "app", { rendered: {
      namespace: { metadata: { name: "books" } },
      pvcs: [],
      deployment: { metadata: { name: "books", namespace: "books" }, spec: { selector: { matchLabels: { app: "books" } }, template: { metadata: { labels: { app: "books" } }, spec: { container: [{ name: "books", image: "books:1" }] } } } },
      service: { metadata: { name: "books", namespace: "books" }, spec: { port: [{ port: 80 }] } },
      ingressPort: 80,
      health: { port: 80, path: "/healthcheck" },
    } })],
    ["an app behind the VPN", (scope) => new JellyfinNativeApp(scope, "app", { vpnEnabled: true, vpnProtocol: "openvpn", vpnConfig: "client" })],
  ];

const helmApps: [string, (scope: Construct) => unknown][] = [
  ["WordPress through its chart", (scope) => new WordPressApp(scope, "app", {})],
];

describe("an app's pods run as nothing of Koala's", () => {

  for (const [name, build] of apps) {
    it(`${name}: no Koala account, no token, nothing privileged, no host folder`, () => {
      expect(rightsProblems(build)).toEqual([]);
    });
  }

  it("a model server: no Koala account, no token, nothing privileged, and of the host only the model cache", () => {
    expect(rightsProblems((scope) => new VllmApp(scope, "app", { image: "vllm/vllm-openai:v0.32.0", gpuVendor: "nvidia", gpuResource: "nvidia.com/gpu", gpuCount: 1, model: "Qwen/Qwen2.5-0.5B-Instruct", cachePvc: MODEL_CACHE }), MODEL_CACHE)).toEqual([]);
    expect(rightsProblems((scope) => new VllmApp(scope, "app", { image: "vllm/vllm-openai-rocm:v0.32.0", gpuVendor: "amd", gpuResource: "amd.com/gpu-ai-pro-r9700", gpuCount: 1, model: "Qwen/Qwen2.5-0.5B-Instruct", cachePvc: MODEL_CACHE }), MODEL_CACHE)).toEqual([]);
    expect(rightsProblems((scope) => new TabbyApiApp(scope, "app", { image: "ghcr.io/theroyallab/tabbyapi:latest", gpuCount: 1, model: "turboderp/Qwen3-27B-exl3", modelSizeBytes: 20e9, cachePvc: MODEL_CACHE }), MODEL_CACHE)).toEqual([]);
    expect(rightsProblems((scope) => new RadianceApp(scope, "app", { image: "stilldeadcode/radiance:2.10.0", namespace: "llama", gpuCount: 1, gpuResource: "amd.com/gpu-ai-pro-r9700", model: "StillDeadcode/minicpm5-2b-iq8r", file: "minicpm5-2b-iq8r.rad", apiKey: "k", cachePvc: MODEL_CACHE }), MODEL_CACHE)).toEqual([]);
  });
});

interface NamespacedResources {
  kubernetes_ingress_v1?: Record<string, unknown>;
  kubernetes_service?: Record<string, { metadata: { name: string }; spec: { port: { port: number }[] } }>;
  kubernetes_config_map?: Record<string, { metadata: { name: string; namespace: string }; data?: Record<string, string> }>;
  kubernetes_manifest?: Record<string, { manifest: { kind: string; metadata: { namespace: string } } }>;
}

const NAMESPACE_MADE_HERE = /^\$\{kubernetes_namespace\.[^.]+\.metadata\[0\]\.name\}$/;

const resourcesOf = (build: (scope: Construct) => unknown): NamespacedResources =>
  (JSON.parse(Testing.synthScope((scope) => { build(scope); })) as { resource: NamespacedResources }).resource;

const webNamesOf = (resources: NamespacedResources) => Object.values(resources.kubernetes_config_map ?? {}).filter((map) => map.metadata.name === "koala-web");

function madeBeforeItsNamespace(build: (scope: Construct) => unknown): string[] {
  const resources = resourcesOf(build);
  const names = webNamesOf(resources).map((map) => ["the name of its web Service", map.metadata.namespace] as const);
  const probes = Object.values(resources.kubernetes_manifest ?? {}).filter((m) => m.manifest.kind === "Probe").map((probe) => ["its probe", probe.manifest.metadata.namespace] as const);
  return [...names, ...probes].filter(([, namespace]) => !NAMESPACE_MADE_HERE.test(namespace)).map(([what, namespace]) => `${what} names the namespace ${namespace}, not the one it makes, so Terraform may make it first`);
}

function undeclaredMemory(build: (scope: Construct) => unknown): string[] {
  const deployments = deploymentsOf(build);
  if (deployments.length === 0) return ["no pod was synthesized"];
  return deployments.flatMap(({ metadata, spec: { template: { spec: pod } } }) =>
    [...(pod.container ?? []), ...(pod.init_container ?? [])].flatMap((c) => [
      ...(c.resources?.requests?.memory ? [] : [`${metadata.name}'s ${c.name} says no memory it needs`]),
      ...(c.resources?.requests?.cpu ? [] : [`${metadata.name}'s ${c.name} says no CPU it needs`]),
    ]));
}

describe("an app's pods say how much memory and CPU they need, so its machine places them only where that much is unclaimed and a busy machine still gives them their share", () => {
  for (const [name, build] of apps.filter(([named]) => !named.startsWith("an app from a spec"))) {
    it(`${name}: every container says its memory and CPU`, () => {
      expect(undeclaredMemory(build)).toEqual([]);
    });
  }

  it("a model server: every container says its memory and CPU", () => {
    expect(undeclaredMemory((scope) => new VllmApp(scope, "app", { image: "vllm/vllm-openai:v0.32.0", gpuVendor: "nvidia", gpuResource: "nvidia.com/gpu", gpuCount: 1, model: "Qwen/Qwen2.5-0.5B-Instruct", cachePvc: MODEL_CACHE }))).toEqual([]);
    expect(undeclaredMemory((scope) => new TabbyApiApp(scope, "app", { image: "ghcr.io/theroyallab/tabbyapi:latest", gpuCount: 1, model: "turboderp/Qwen3-27B-exl3", modelSizeBytes: 20e9, cachePvc: MODEL_CACHE }))).toEqual([]);
    expect(undeclaredMemory((scope) => new RadianceApp(scope, "app", { image: "stilldeadcode/radiance:2.10.0", namespace: "llama", gpuCount: 1, gpuResource: "amd.com/gpu-ai-pro-r9700", model: "StillDeadcode/minicpm5-2b-iq8r", file: "minicpm5-2b-iq8r.rad", apiKey: "k", cachePvc: MODEL_CACHE }))).toEqual([]);
  });
});

const NO_WEB_PAGE = ["Palworld", "an app from a spec"];

describe("an app names the Service people open it at, for Koala to give addresses to, and makes no route of its own", () => {
  for (const [name, build] of apps) {
    it(`${name}: ${NO_WEB_PAGE.includes(name) ? "has no web page, and names none" : "one of its own Services, at a port that Service has"}`, () => {
      const resources = resourcesOf(build);
      expect(resources.kubernetes_ingress_v1).toBeUndefined();
      const services = Object.values(resources.kubernetes_service ?? {});
      const named = webNamesOf(resources).map((map) => services.some((service) => service.metadata.name === map.data?.service && service.spec.port.some((port) => String(port.port) === map.data?.port)));
      expect(named).toEqual(NO_WEB_PAGE.includes(name) ? [] : [true]);
    });
  }

  for (const [name, build] of helmApps) {
    it(`${name}: the Service its chart makes`, () => {
      expect(webNamesOf(resourcesOf(build)).map((map) => map.data)).toEqual([{ service: name.startsWith("Nextcloud") ? "nextcloud" : "wordpress", port: "80" }]);
    });
  }
});

describe("the name of an app's web Service and its probe wait for the namespace they live in", () => {
  it("an app from a spec a person opens names its web Service and makes a probe at all", () => {
    const resources = resourcesOf(apps.find(([name]) => name === "an app from a spec a person opens")![1]);
    expect(webNamesOf(resources)).toHaveLength(1);
    expect(Object.values(resources.kubernetes_manifest ?? {}).filter((m) => m.manifest.kind === "Probe")).toHaveLength(1);
  });

  for (const [name, build] of [...apps, ...helmApps]) {
    it(`${name}: made only once its namespace is`, () => {
      expect(madeBeforeItsNamespace(build)).toEqual([]);
    });
  }
});

const keepsADisk = ({ spec }: Synthed): boolean => (spec.template.spec.volume ?? []).some((volume) => volume.persistent_volume_claim);

describe("a pod that keeps a disk", () => {
  it.each(apps)("%s stops before its next one starts, so two never open the same files", (_app, build) => {
    expect(deploymentsOf(build).filter((made) => keepsADisk(made) && made.spec.strategy?.type !== "Recreate").map((made) => made.metadata.name)).toEqual([]);
  });

  it("is looked for in the databases as well as the apps", () => {
    const keeping = (build: (scope: Construct) => unknown) => deploymentsOf(build).filter(keepsADisk).map((made) => made.metadata.name).sort();
    expect(keeping((scope) => new NextcloudNativeApp(scope, "app", {}))).toEqual(["nextcloud", "nextcloud-db"]);
    expect(keeping((scope) => new WordPressNativeApp(scope, "app", { dbPassword: "db", dbRootPassword: "root" }))).toEqual(["wordpress", "wordpress-db"]);
    expect(keeping((scope) => new ImmichNativeApp(scope, "app", { mlDevice: "cpu" }))).toEqual(["immich"]);
  });

  it("leaves an app that keeps none to start its next pod first, so it never stops answering", () => {
    expect(deploymentsOf((scope) => new SearxngNativeApp(scope, "app", {})).map((made) => made.spec.strategy?.type)).toEqual([undefined]);
  });
});
