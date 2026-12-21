import { Construct, Namespace, appDeployment, type DeploymentSpecTemplateSpec, Service, PersistentVolumeClaim, type VpnConfig, defaultServiceType, exposeApp } from "../lib/native-app.js";
import {
  IMMICH_CACHE_IMAGE, IMMICH_DATABASE_IMAGE, IMMICH_DATABASE_PATH, IMMICH_MEDIA_PATH, IMMICH_ML_CACHE_PATH, IMMICH_ML_IMAGES, IMMICH_SERVER_IMAGE, IMMICH_VIDEO_GROUP, IMMICH_VOLUMES,
  immichCacheCommand, immichDatabaseCommand, immichDatabaseEnv, immichMlEnv, immichServerEnv, type ImmichMlDevice,
} from "../lib/immich-images.js";

export interface ImmichNativeConfig extends VpnConfig {
  readonly namespace?: string;
  readonly libraryStorage?: string;
  readonly databaseStorage?: string;
  readonly serviceType?: string;
  readonly mlDevice: ImmichMlDevice;
  readonly mlGpuResource?: string | undefined;
}

const envOf = (env: Readonly<Record<string, string>>) => Object.entries(env).map(([name, value]) => ({ name, value }));

export class ImmichNativeApp extends Construct {
  constructor(scope: Construct, id: string, config: ImmichNativeConfig) {
    super(scope, id);

    const onGpu = config.mlDevice !== "cpu";
    if (onGpu && !config.mlGpuResource) throw new Error("Immich's machine learning on a GPU needs to be told the resource its device plugin offers it under");
    const mlGpu = onGpu && config.mlGpuResource ? { [config.mlGpuResource]: "1" } : {};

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
        {
          name: "machine-learning",
          image: IMMICH_ML_IMAGES[config.mlDevice],
          env: envOf(immichMlEnv()),
          resources: { ...(onGpu ? { limits: mlGpu } : {}), requests: { memory: "1Gi", cpu: "100m", ...mlGpu } },
          volumeMount: [{ name: "ml-cache-vol", mountPath: IMMICH_ML_CACHE_PATH }],
        },
      ],
      volume: [
        { name: "library-vol", persistentVolumeClaim: { claimName: libraryPvc.metadata.name } },
        { name: "database-vol", persistentVolumeClaim: { claimName: databasePvc.metadata.name } },
        { name: "database-shm", emptyDir: { medium: "Memory", sizeLimit: "128Mi" } },
        { name: "ml-cache-vol", persistentVolumeClaim: { claimName: mlCachePvc.metadata.name } },
      ],
      ...(config.mlDevice === "rocm" ? { securityContext: { supplementalGroups: [IMMICH_VIDEO_GROUP] } } : {}),
    };

    appDeployment(this, "immich-deployment", { name: "immich", namespace: ns.metadata.name, label: `immich-${id}`, pod: podSpec, vpn: config });

    new Service(this, "immich-service", {
      metadata: {
        name: "immich",
        namespace: ns.metadata.name,
      },
      spec: {
        type: serviceType,
        selector: { app: `immich-${id}` },
        port: [{ port: 2283, targetPort: "2283" }],
      },
    });

    exposeApp(this, {
      namespace: ns,
      serviceName: "immich",
      servicePort: 2283,
      hostname: `${namespaceName}.apps.local`,
    });
  }
}
