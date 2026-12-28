import { Testing } from "cdktf";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { WordPressNativeApp } from "./wordpress-native.js";
import { NextcloudNativeApp } from "./nextcloud-native.js";
import { PrometheusApp } from "./prometheus.js";
import { TraefikApp } from "./traefik.js";
import { ImmichNativeApp } from "./immich-native.js";
import { IMMICH_CACHE_IMAGE, IMMICH_DATABASE_IMAGE, IMMICH_ML_IMAGES, IMMICH_SERVER_IMAGE } from "../lib/immich-images.js";
import { NEXTCLOUD_DATABASE_IMAGE, NEXTCLOUD_IMAGE } from "../lib/nextcloud-images.js";

interface Env { name: string; value?: string; value_from?: { secret_key_ref?: { name: string; key: string } } }
interface Container { name: string; image: string; env?: Env[]; volume_mount?: { name: string; mount_path: string }[] }
interface Deployment { metadata: { name: string; namespace: string }; spec: { template: { spec: { container: Container[]; volume?: { name: string; persistent_volume_claim?: { claim_name: string } }[] } } } }
interface Service { metadata: { name: string }; spec: { type?: string; port: { port: number }[] } }
interface Claim { metadata: { name: string }; spec: { resources: { requests: { storage: string } } } }
interface Release { name: string; chart: string; version?: string; namespace: string; set?: { name: string; value: string }[]; values?: string[] }
interface Resources {
  kubernetes_namespace?: Record<string, { metadata: { name: string } }>;
  kubernetes_deployment?: Record<string, Deployment>;
  kubernetes_service?: Record<string, Service>;
  kubernetes_persistent_volume_claim?: Record<string, Claim>;
  kubernetes_secret?: Record<string, { metadata: { name: string }; data: Record<string, string> }>;
  kubernetes_network_policy_v1?: Record<string, { spec: unknown }>;
  helm_release?: Record<string, Release>;
}

const synth = (build: (scope: never) => unknown): Resources =>
  (JSON.parse(Testing.synthScope((scope) => { build(scope as never); })) as { resource: Resources }).resource;

const named = <T extends { metadata: { name: string } }>(records: Record<string, T> | undefined, name: string): T | undefined =>
  Object.values(records ?? {}).find((record) => record.metadata.name === name);

const nameBehind = (resources: Resources, kind: "kubernetes_secret" | "kubernetes_persistent_volume_claim", token: string | undefined): string | undefined => {
  const id = token?.match(new RegExp(`^\\$\\{${kind}\\.([^.]+)\\.metadata\\[0\\]\\.name\\}$`))?.[1];
  return id === undefined ? token : resources[kind]?.[id]?.metadata.name;
};

const secretRefs = (resources: Resources, deployment: Deployment | undefined): Record<string, string> =>
  Object.fromEntries((deployment?.spec.template.spec.container ?? []).flatMap((c) => c.env ?? [])
    .filter((env) => env.value_from?.secret_key_ref).map((env) => [env.name, `${nameBehind(resources, "kubernetes_secret", env.value_from!.secret_key_ref!.name)}/${env.value_from!.secret_key_ref!.key}`]));

const plainPasswords = (resources: Resources): string[] =>
  Object.values(resources.kubernetes_deployment ?? {}).flatMap((d) => d.spec.template.spec.container.flatMap((c) => c.env ?? []))
    .filter((env) => /PASSWORD|SECRET|TOKEN/.test(env.name) && env.value !== undefined).map((env) => env.name);

beforeEach(() => { vi.stubEnv("APP_SERVICE_TYPE", "NodePort"); });
afterEach(() => { vi.unstubAllEnvs(); });

describe("WordPress", () => {
  const resources = () => synth((scope) => new WordPressNativeApp(scope, "app", { namespace: "blog", dbPassword: "db-generated", dbRootPassword: "root-generated", webTag: "6.8-apache", dbStorage: "5Gi" }));

  it("deploys its site and its database in the app's namespace, on the images asked for", () => {
    const r = resources();
    expect(named(r.kubernetes_namespace, "blog")).toBeDefined();
    expect(named(r.kubernetes_deployment, "wordpress")?.spec.template.spec.container[0]?.image).toBe("library/wordpress:6.8-apache");
    expect(named(r.kubernetes_deployment, "wordpress-db")?.spec.template.spec.container[0]?.image).toBe("library/mariadb:11.4");
  });

  it("is reached through a Service of the type it is told, and keeps its database on a volume of the size asked", () => {
    const r = resources();
    expect(named(r.kubernetes_service, "wordpress")?.spec).toMatchObject({ type: "NodePort", port: [{ port: 80 }] });
    expect(named(r.kubernetes_persistent_volume_claim, "wordpress-db-pvc")?.spec.resources.requests.storage).toBe("5Gi");
    const web = named(r.kubernetes_deployment, "wordpress")?.spec.template.spec;
    expect(nameBehind(r, "kubernetes_persistent_volume_claim", web?.volume?.[0]?.persistent_volume_claim?.claim_name)).toBe("wordpress-web-pvc");
    expect(JSON.stringify(web?.container[0])).toContain('"mount_path":"/var/www/html"');
    const db = named(r.kubernetes_deployment, "wordpress-db")?.spec.template.spec;
    expect(nameBehind(r, "kubernetes_persistent_volume_claim", db?.volume?.[0]?.persistent_volume_claim?.claim_name)).toBe("wordpress-db-pvc");
    expect(db?.container[0]?.volume_mount?.[0]?.mount_path).toBe("/var/lib/mysql");
  });

  it("reads its database passwords from a Secret, never as plain values in its Deployments", () => {
    const r = resources();
    expect(plainPasswords(r)).toEqual([]);
    expect(secretRefs(r, named(r.kubernetes_deployment, "wordpress"))).toEqual({ WORDPRESS_DB_PASSWORD: "wordpress-db-credentials/mysql-password" });
    expect(secretRefs(r, named(r.kubernetes_deployment, "wordpress-db"))).toEqual({ MYSQL_PASSWORD: "wordpress-db-credentials/mysql-password", MYSQL_ROOT_PASSWORD: "wordpress-db-credentials/mysql-root-password" });
    expect(named(r.kubernetes_secret, "wordpress-db-credentials")?.data).toEqual({ "mysql-password": "db-generated", "mysql-root-password": "root-generated" });
  });
});

describe("Nextcloud", () => {
  const resources = () => synth((scope) => new NextcloudNativeApp(scope, "app", { namespace: "cloud", adminPassword: "admin-password-never-in-a-spec", webStorage: "20Gi", dbStorage: "3Gi" }));

  it("deploys its site and its database in the app's namespace", () => {
    const r = resources();
    expect(named(r.kubernetes_namespace, "cloud")).toBeDefined();
    expect(named(r.kubernetes_deployment, "nextcloud")).toBeDefined();
    expect(named(r.kubernetes_deployment, "nextcloud-db")).toBeDefined();
  });

  it("is reached through a Service of the type it is told, and keeps its files and database on volumes of the sizes asked", () => {
    const r = resources();
    expect(named(r.kubernetes_service, "nextcloud")?.spec).toMatchObject({ type: "NodePort", port: [{ port: 80 }] });
    expect(named(r.kubernetes_persistent_volume_claim, "nextcloud-web-pvc")?.spec.resources.requests.storage).toBe("20Gi");
    expect(named(r.kubernetes_persistent_volume_claim, "nextcloud-db-pvc")?.spec.resources.requests.storage).toBe("3Gi");
  });

  it("reads its admin and database passwords from a Secret, never as plain values in its Deployments", () => {
    const r = resources();
    expect(plainPasswords(r)).toEqual([]);
    expect(JSON.stringify(r.kubernetes_deployment)).not.toContain("admin-password-never-in-a-spec");
    expect(secretRefs(r, named(r.kubernetes_deployment, "nextcloud"))).toMatchObject({ MYSQL_PASSWORD: "nextcloud-db-credentials/mysql-password", NEXTCLOUD_ADMIN_PASSWORD: "nextcloud-db-credentials/admin-password" });
    expect(named(r.kubernetes_secret, "nextcloud-db-credentials")?.data["admin-password"]).toBe("admin-password-never-in-a-spec");
  });

  it("runs the pinned Nextcloud and its pinned database, never an image a person names", () => {
    const r = resources();
    expect(named(r.kubernetes_deployment, "nextcloud")?.spec.template.spec.container.map((one) => one.image)).toEqual([NEXTCLOUD_IMAGE]);
    expect(named(r.kubernetes_deployment, "nextcloud-db")?.spec.template.spec.container.map((one) => one.image)).toEqual([NEXTCLOUD_DATABASE_IMAGE]);
  });

  it("gives its container the values Koala signs people in with, the client's secret by reference to the sign-in Secret", () => {
    const signIn = { secretName: "cloud-sign-in", secretData: { KOALA_OIDC_CLIENT_SECRET: "client-secret-never-in-a-spec" }, env: [{ name: "KOALA_OIDC_CLIENT_SECRET", secretKey: "KOALA_OIDC_CLIENT_SECRET" }, { name: "KOALA_APP_URL", value: "https://cloud.me.example" }], mounts: [] };
    const r = synth((scope) => new NextcloudNativeApp(scope, "app", { namespace: "cloud", signIn }));
    const cloud = named(r.kubernetes_deployment, "nextcloud");
    expect(secretRefs(r, cloud)).toMatchObject({ KOALA_OIDC_CLIENT_SECRET: "cloud-sign-in/KOALA_OIDC_CLIENT_SECRET" });
    expect(JSON.stringify(r.kubernetes_deployment)).not.toContain("client-secret-never-in-a-spec");
    expect(cloud?.spec.template.spec.container[0]?.env).toContainEqual({ name: "KOALA_APP_URL", value: "https://cloud.me.example" });
  });

  it("makes a password of its own for each deploy when none is given", () => {
    const one = named(synth((scope) => new NextcloudNativeApp(scope, "app", {})).kubernetes_secret, "nextcloud-db-credentials")?.data;
    const two = named(synth((scope) => new NextcloudNativeApp(scope, "app", {})).kubernetes_secret, "nextcloud-db-credentials")?.data;
    expect(one?.["admin-password"]).toMatch(/^[0-9a-f]{48}$/);
    expect(one?.["admin-password"]).not.toBe(two?.["admin-password"]);
  });
});

describe("Prometheus", () => {
  const release = (config: ConstructorParameters<typeof PrometheusApp>[2]) => Object.values(synth((scope) => new PrometheusApp(scope, "app", config)).helm_release ?? {})[0];

  it("deploys the pinned kube-prometheus-stack in the app's namespace, its Service of the type it is told and its volume the size asked", () => {
    expect(named(synth((scope) => new PrometheusApp(scope, "app", { namespace: "metrics" })).kubernetes_namespace, "metrics")).toBeDefined();
    const r = release({ namespace: "metrics", serverStorage: "30Gi", webTag: "v3.5.0" });
    expect(r).toMatchObject({ name: "prometheus", chart: "kube-prometheus-stack", version: "91.7.0" });
    expect(r?.set).toEqual(expect.arrayContaining([
      { name: "prometheus.prometheusSpec.service.type", value: "NodePort" },
      { name: "prometheus.prometheusSpec.storageSpec.volumeClaimTemplate.spec.resources.requests.storage", value: "30Gi" },
      { name: "prometheus.prometheusSpec.image.tag", value: "v3.5.0" },
    ]));
  });

  it("holds no secret of its own in what it hands Helm", () => {
    expect(JSON.stringify(release({}))).not.toMatch(/password|token|secret/i);
  });
});

describe("Immich", () => {
  interface Full extends Container { args?: string[]; command?: string[]; resources?: { limits?: Record<string, string>; requests?: Record<string, string> }; security_context?: { supplemental_groups?: number[] } }
  type Config = ConstructorParameters<typeof ImmichNativeApp>[2];
  const resources = (config: Partial<NonNullable<Config>> = {}) => synth((scope) => new ImmichNativeApp(scope, "app", { namespace: "photos", libraryStorage: "50Gi", databaseStorage: "8Gi", gpu: "none", ...config }));
  type Pod = { container: Full[]; enable_service_links?: boolean; security_context?: { supplemental_groups?: number[] }; volume?: { name: string; persistent_volume_claim?: { claim_name: string }; empty_dir?: { medium?: string } }[] };
  type Labelled = { metadata: { labels?: Record<string, string> }; spec: { selector: { match_labels: Record<string, string> }; template: { metadata: { labels: Record<string, string> } } } };
  const podOf = (r: Resources, name = "immich") => named(r.kubernetes_deployment, name)?.spec.template.spec as Pod | undefined;
  const pod = () => podOf(resources());
  const env = (container: Full | undefined) => Object.fromEntries((container?.env ?? []).map((one) => [one.name, one.value]));
  const mlPod = (r: Resources) => podOf(r, "immich-machine-learning");
  const ml = (r: Resources) => mlPod(r)?.container[0];
  const labelled = (r: Resources, name: string) => named(r.kubernetes_deployment, name) as unknown as Labelled;
  const PART = { "koala.app/runs-without": "photo-recognition" };

  it("runs the pinned Immich server with its own database and cache beside it in one pod, each answering only that pod, and its machine learning in a pod of its own", () => {
    const r = resources();
    const containers = podOf(r)?.container ?? [];
    expect(containers.map((one) => [one.name, one.image])).toEqual([
      ["immich", IMMICH_SERVER_IMAGE],
      ["database", IMMICH_DATABASE_IMAGE],
      ["cache", IMMICH_CACHE_IMAGE],
    ]);
    expect(mlPod(r)?.container.map((one) => [one.name, one.image])).toEqual([["machine-learning", IMMICH_ML_IMAGES.none]]);
    expect(env(containers[0])).toMatchObject({ DB_HOSTNAME: "127.0.0.1", DB_PORT: "5432", DB_DATABASE_NAME: "immich", REDIS_HOSTNAME: "127.0.0.1", REDIS_PORT: "6379", IMMICH_MACHINE_LEARNING_URL: "http://immich-machine-learning:3003" });
    expect(containers[1]?.args).toEqual(expect.arrayContaining(["listen_addresses=127.0.0.1"]));
    expect(containers[2]?.args).toEqual(["valkey-server", "--bind", "127.0.0.1", "--port", "6379"]);
    expect(env(ml(r))).toMatchObject({ IMMICH_HOST: "0.0.0.0", IMMICH_PORT: "3003", MACHINE_LEARNING_CACHE_FOLDER: "/cache" });
  });

  it("answers its machine learning's Service, inside the cluster only, to its own server's pod and no other", () => {
    const r = resources();
    const server = labelled(r, "immich").spec.selector.match_labels;
    const recognition = labelled(r, "immich-machine-learning").spec.selector.match_labels;
    expect(recognition).not.toEqual(server);
    expect(named(r.kubernetes_service, "immich-machine-learning")?.spec).toMatchObject({ type: "ClusterIP", selector: recognition, port: [{ port: 3003, target_port: "3003" }] });
    expect(named(r.kubernetes_service, "immich")?.spec).toMatchObject({ selector: server });
    const policy = Object.values(r.kubernetes_network_policy_v1 ?? {});
    expect(policy).toHaveLength(1);
    expect(policy[0]?.spec).toEqual({
      pod_selector: { match_labels: recognition },
      policy_types: ["Ingress"],
      ingress: [{ from: [{ pod_selector: { match_labels: server } }], ports: [{ port: "3003", protocol: "TCP" }] }],
    });
  });

  it("marks its machine learning, and nothing else, as what it runs without, on what is judged by it: its deployment, pod and Service", () => {
    const r = resources();
    const recognition = labelled(r, "immich-machine-learning");
    expect(recognition.metadata.labels).toMatchObject(PART);
    expect(recognition.spec.template.metadata.labels).toMatchObject(PART);
    expect(recognition.spec.selector.match_labels).not.toHaveProperty("koala.app/runs-without");
    expect((named(r.kubernetes_service, "immich-machine-learning") as { metadata: { labels?: object } } | undefined)?.metadata.labels).toEqual(PART);
    expect(JSON.stringify([labelled(r, "immich"), named(r.kubernetes_service, "immich")])).not.toContain("runs-without");
  });

  it("is told no address by the cluster in its environment, since its Service's would be read as the port it listens on", () => {
    const r = resources();
    expect([podOf(r)?.enable_service_links, mlPod(r)?.enable_service_links]).toEqual([false, false]);
  });

  it("keeps its machine learning off the VPN its server is on", () => {
    const r = resources({ vpnEnabled: true, vpnProtocol: "openvpn", vpnConfig: "client" });
    expect(podOf(r)?.container.map((one) => one.name)).toContain("vpn-sidecar");
    expect(mlPod(r)?.container.map((one) => one.name)).toEqual(["machine-learning"]);
  });

  it("keeps the photos, the database and machine learning's models on volumes of their own, the photos and the database each of the size asked, and is reached through its Service", () => {
    const r = resources();
    expect(named(r.kubernetes_persistent_volume_claim, "immich-library-pvc")?.spec.resources.requests.storage).toBe("50Gi");
    expect(named(r.kubernetes_persistent_volume_claim, "immich-database-pvc")?.spec.resources.requests.storage).toBe("8Gi");
    expect(named(r.kubernetes_persistent_volume_claim, "immich-ml-cache-pvc")?.spec.resources.requests.storage).toBe("10Gi");
    const mounts = Object.fromEntries((pod()?.container ?? []).map((one) => [one.name, (one.volume_mount ?? []).map((mount) => mount.mount_path)]));
    expect(mounts).toMatchObject({ immich: ["/data"], database: expect.arrayContaining(["/var/lib/postgresql/data", "/dev/shm"]) as unknown });
    expect(ml(r)?.volume_mount?.map((mount) => mount.mount_path)).toEqual(["/cache"]);
    const claimsOf = (one: Pod | undefined) => (one?.volume ?? []).flatMap((volume) => (volume.persistent_volume_claim ? [nameBehind(r, "kubernetes_persistent_volume_claim", volume.persistent_volume_claim.claim_name)] : [])).sort();
    expect(claimsOf(podOf(r))).toEqual(["immich-database-pvc", "immich-library-pvc"]);
    expect(claimsOf(mlPod(r))).toEqual(["immich-ml-cache-pvc"]);
    expect(named(r.kubernetes_service, "immich")?.spec).toMatchObject({ type: "NodePort", port: [{ port: 2283 }] });
    expect(plainPasswords(r)).toEqual([]);
  });

  it("asks for no GPU on the CPU image, saying its limits are none, since limits left out keep the GPU it had before", () => {
    const r = resources();
    expect(ml(r)?.resources?.limits).toEqual({});
    expect(ml(r)?.image).toBe(IMMICH_ML_IMAGES.none);
    expect(JSON.stringify(r)).not.toMatch(/nvidia\.com|amd\.com/);
    expect(mlPod(r)?.security_context).toBeUndefined();
  });

  it("runs the CUDA image on one GPU of the resource the machine offers its NVIDIA cards under, which its server's pod never asks for", () => {
    const r = resources({ gpu: "nvidia", gpuResource: "nvidia.com/gpu" });
    expect(ml(r)?.image).toBe(IMMICH_ML_IMAGES.nvidia);
    expect(ml(r)?.resources?.limits).toMatchObject({ "nvidia.com/gpu": "1" });
    expect(JSON.stringify(podOf(r))).not.toContain("nvidia.com");
  });

  it("runs the ROCm image on one card of the AMD product resource asked, in the video group that opens /dev/kfd and /dev/dri", () => {
    const r = resources({ gpu: "amd", gpuResource: "amd.com/gpu-ai-pro-r9700" });
    expect(ml(r)?.image).toBe(IMMICH_ML_IMAGES.amd);
    expect(ml(r)?.resources?.limits).toMatchObject({ "amd.com/gpu-ai-pro-r9700": "1" });
    expect(mlPod(r)?.security_context?.supplemental_groups).toEqual([44]);
    expect(podOf(r)?.security_context).toBeUndefined();
  });

  it("is refused when told to run on a GPU without the resource its device plugin offers it under", () => {
    expect(() => resources({ gpu: "amd" })).toThrow("Immich's machine learning on a GPU needs to be told the resource its device plugin offers it under");
  });
});

describe("Traefik", () => {
  const release = (config: ConstructorParameters<typeof TraefikApp>[2]) => Object.values(synth((scope) => new TraefikApp(scope, "app", config)).helm_release ?? {})[0];

  it("deploys the pinned Traefik chart, its Service of the type it is told, on ports apart from the cluster's own ingress", () => {
    expect(named(synth((scope) => new TraefikApp(scope, "app", { namespace: "edge" })).kubernetes_namespace, "edge")).toBeDefined();
    const r = release({ namespace: "edge", webTag: "v3.4.0" });
    expect(r).toMatchObject({ name: "traefik", chart: "traefik", version: "41.4.0" });
    expect(r?.set).toEqual([{ name: "service.spec.type", value: "NodePort" }]);
    const values = JSON.parse(r?.values?.[0] ?? "{}") as { ports: { web: { port: number }; websecure: { port: number } }; ingressClass: { enabled: boolean }; image: { tag: string } };
    expect(values.ports).toEqual({ web: { port: 18080 }, websecure: { port: 18443 } });
    expect(values.ingressClass.enabled).toBe(false);
    expect(values.image.tag).toBe("v3.4.0");
  });

  it("holds no secret of its own in what it hands Helm", () => {
    expect(JSON.stringify(release({}))).not.toMatch(/password|token|secret/i);
  });

  it("refuses to deploy when it is not told how its Service is reached", () => {
    vi.stubEnv("APP_SERVICE_TYPE", "");
    expect(() => release({})).toThrow(/APP_SERVICE_TYPE/);
  });
});
