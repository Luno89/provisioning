import { Construct, Namespace, appDeployment, type DeploymentSpecTemplateSpec, Service, PersistentVolumeClaim, type VpnConfig, defaultServiceType, exposeApp } from "../lib/native-app.js";
import { RUNS_WITHOUT_LABEL } from "@koala/provision/optional-parts";
import { NetworkPolicyV1 } from "../.gen/providers/kubernetes/network-policy-v1/index.js";
import {
  IMMICH_CACHE_IMAGE, IMMICH_DATABASE_IMAGE, IMMICH_DATABASE_PATH, IMMICH_MEDIA_PATH, IMMICH_ML_CACHE_PATH, IMMICH_ML_IMAGES, IMMICH_ML_NAME, IMMICH_ML_PORT, IMMICH_SERVER_IMAGE, IMMICH_VIDEO_GROUP, IMMICH_VOLUMES,
  immichCacheCommand, immichDatabaseCommand, immichDatabaseEnv, immichMlEnv, immichServerEnv, type ImmichGpu,
} from "../lib/immich-images.js";

export interface ImmichNativeConfig extends VpnConfig {
  readonly namespace?: string;
  readonly libraryStorage?: string;
  readonly databaseStorage?: string;
  readonly serviceType?: string;
  readonly gpu: ImmichGpu;
  readonly gpuResource?: string | undefined;
}

const envOf = (env: Readonly<Record<string, string>>) => Object.entries(env).map(([name, value]) => ({ name, value }));

export class ImmichNativeApp extends Construct {
  constructor(scope: Construct, id: string, config: ImmichNativeConfig) {
    super(scope, id);

    const onGpu = config.gpu !== "none";
    if (onGpu && !config.gpuResource) throw new Error("Immich's machine learning on a GPU needs to be told the resource its device plugin offers it under");
    const mlGpu = onGpu && config.gpuResource ? { [config.gpuResource]: "1" } : {};

    const namespaceName = config.namespace || "immich-native";
    const serviceType = config.serviceType || defaultServiceType();

    const ns = new Namespace(this, "ns", {
      metadata: {
        name: namespaceName,
      },
    });

    const claim = (claimId: string, name: string, storage: string) => new PersistentVolumeClaim(this, claimId, {
      metadata: { name, namespace: ns.metadata.name },
      spec: { accessModes: ["ReadWriteOnce"], resources: { requests: { storage } } },
      waitUntilBound: false,
    });
    const libraryPvc = claim("library-pvc", IMMICH_VOLUMES.library.claim, config.libraryStorage || IMMICH_VOLUMES.library.size);
    const databasePvc = claim("database-pvc", IMMICH_VOLUMES.db.claim, config.databaseStorage || IMMICH_VOLUMES.db.size);
    const mlCachePvc = claim("ml-cache-pvc", "immich-ml-cache-pvc", "10Gi");

    const podSpec: DeploymentSpecTemplateSpec = {
      enableServiceLinks: false,
      container: [
        {
          name: "immich",
          image: IMMICH_SERVER_IMAGE,
          env: envOf(immichServerEnv()),
          resources: { requests: { memory: "1Gi", cpu: "100m" } },
          port: [{ containerPort: 2283 }],
          volumeMount: [{ name: "library-vol", mountPath: IMMICH_MEDIA_PATH }],
        },
        {
          name: "database",
          image: IMMICH_DATABASE_IMAGE,
          args: immichDatabaseCommand(),
          env: envOf(immichDatabaseEnv),
          resources: { requests: { memory: "256Mi", cpu: "50m" } },
          volumeMount: [
            { name: "database-vol", mountPath: IMMICH_DATABASE_PATH, subPath: "pgdata" },
            { name: "database-shm", mountPath: "/dev/shm" },
          ],
        },
        {
          name: "cache",
          image: IMMICH_CACHE_IMAGE,
          args: immichCacheCommand(),
          resources: { requests: { memory: "64Mi", cpu: "10m" } },
        },
      ],
      volume: [
        { name: "library-vol", persistentVolumeClaim: { claimName: libraryPvc.metadata.name } },
        { name: "database-vol", persistentVolumeClaim: { claimName: databasePvc.metadata.name } },
        { name: "database-shm", emptyDir: { medium: "Memory", sizeLimit: "128Mi" } },
      ],
    };

    const mlPodSpec: DeploymentSpecTemplateSpec = {
      enableServiceLinks: false,
      container: [
        {
          name: "machine-learning",
          image: IMMICH_ML_IMAGES[config.gpu],
          env: envOf(immichMlEnv()),
          resources: { ...(onGpu ? { limits: mlGpu } : {}), requests: { memory: "1Gi", cpu: "100m", ...mlGpu } },
          port: [{ containerPort: IMMICH_ML_PORT }],
          volumeMount: [{ name: "ml-cache-vol", mountPath: IMMICH_ML_CACHE_PATH }],
        },
      ],
      volume: [{ name: "ml-cache-vol", persistentVolumeClaim: { claimName: mlCachePvc.metadata.name } }],
      ...(config.gpu === "amd" ? { securityContext: { supplementalGroups: [IMMICH_VIDEO_GROUP] } } : {}),
    };

    const serverLabel = `immich-${id}`;
    const mlLabel = `${IMMICH_ML_NAME}-${id}`;
    const runsWithout = { [RUNS_WITHOUT_LABEL]: "photo-recognition" };
    appDeployment(this, "immich-deployment", { name: "immich", namespace: ns.metadata.name, label: serverLabel, pod: podSpec, vpn: config });
    appDeployment(this, "immich-ml-deployment", { name: IMMICH_ML_NAME, namespace: ns.metadata.name, label: mlLabel, pod: mlPodSpec, vpn: {}, marks: runsWithout });

    new Service(this, "immich-ml-service", {
      metadata: { name: IMMICH_ML_NAME, namespace: ns.metadata.name, labels: runsWithout },
      spec: { type: "ClusterIP", selector: { app: mlLabel }, port: [{ port: IMMICH_ML_PORT, targetPort: String(IMMICH_ML_PORT) }] },
    });

    new NetworkPolicyV1(this, "immich-ml-netpol", {
      metadata: { name: "immich-machine-learning-restrict-ingress", namespace: ns.metadata.name },
      spec: {
        podSelector: { matchLabels: { app: mlLabel } },
        policyTypes: ["Ingress"],
        ingress: [{ from: [{ podSelector: { matchLabels: { app: serverLabel } } }], ports: [{ port: String(IMMICH_ML_PORT), protocol: "TCP" }] }],
      },
    });

    new Service(this, "immich-service", {
      metadata: {
        name: "immich",
        namespace: ns.metadata.name,
      },
      spec: {
        type: serviceType,
        selector: { app: serverLabel },
        port: [{ port: 2283, targetPort: "2283" }],
      },
    });

    exposeApp(this, {
      namespace: ns,
      serviceName: "immich",
      servicePort: 2283,
    });
  }
}
