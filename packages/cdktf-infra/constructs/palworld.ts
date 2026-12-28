import { Construct } from "constructs";
import { Namespace } from "../.gen/providers/kubernetes/namespace/index.js";
import { AppDeployment } from "../lib/app-deployment.js";
import { PersistentVolumeClaim } from "../.gen/providers/kubernetes/persistent-volume-claim/index.js";
import { createAppProbe } from "../lib/app-probe.js";
import { buildGameContainerPorts, createGameServerService, type GamePort } from "../lib/game-server-ports.js";
import { NATIVE_VOLUMES } from "../lib/volume-sizes.js";

const GAME_PORT = 8211;
const QUERY_PORT = 27015;
const REST_PORT = 8212;
const RCON_PORT = 25575;

// ── DUPLICATED, KNOWINGLY ── apps/backend/src/infrastructure/lib/palworld-settings.ts wins (PALWORLD_SECRET_ENVS).
const SECRET_ENVS = ["ADMIN_PASSWORD", "SERVER_PASSWORD", "RCON_PASSWORD"] as const;
const SECRET_NAME = "palworld-secrets";

const STARTUP_WINDOW_SECONDS = 2400;

export interface PalworldConfig {
  readonly namespace?: string;
  readonly webRepo?: string;
  readonly webTag?: string;
  readonly storage?: string;
  readonly settings?: Record<string, string>;
  readonly cpuRequest?: string;
  readonly memoryRequest?: string;
  readonly cpuLimit?: string;
  readonly memoryLimit?: string;
}

export class PalworldApp extends Construct {
  constructor(scope: Construct, id: string, config: PalworldConfig) {
    super(scope, id);

    const namespaceName = config.namespace || "palworld";
    const image = `${config.webRepo || "thijsvanloef/palworld-server-docker"}:${config.webTag || "latest"}`;
    const storageSize = config.storage || NATIVE_VOLUMES.palworld.data.size;
    const settings = config.settings ?? {};

    const puid = Number(settings.PUID ?? "1000");
    const pgid = Number(settings.PGID ?? "1000");

    const ns = new Namespace(this, "ns", {
      metadata: { name: namespaceName },
    });

    const dataPvc = new PersistentVolumeClaim(this, "data-pvc", {
      metadata: {
        name: NATIVE_VOLUMES.palworld.data.claim,
        namespace: ns.metadata.name,
      },
      spec: {
        accessModes: ["ReadWriteOnce"],
        resources: { requests: { storage: storageSize } },
      },
      waitUntilBound: false,
    });

    const ports: GamePort[] = [
      { name: "game", port: GAME_PORT, protocol: "UDP", exposeOnHost: true },
      { name: "query", port: QUERY_PORT, protocol: "UDP", exposeOnHost: true },
      { name: "rest", port: REST_PORT, protocol: "TCP" },
      { name: "rcon", port: RCON_PORT, protocol: "TCP" },
    ];

    const selector = { app: `palworld-${id}` };

    new AppDeployment(this, "deployment", {
      waitForRollout: false,
      metadata: {
        name: "palworld",
        namespace: ns.metadata.name,
        labels: selector,
      },
      spec: {
        replicas: "1",
        strategy: { type: "Recreate" },
        progressDeadlineSeconds: STARTUP_WINDOW_SECONDS + 60,
        selector: { matchLabels: selector },
        template: {
          metadata: { labels: selector },
          spec: {
            terminationGracePeriodSeconds: 60,
            securityContext: {
              runAsUser: String(puid),
              runAsGroup: String(pgid),
              fsGroup: String(pgid),
            },
            container: [
              {
                name: "palworld",
                image,
                imagePullPolicy: "IfNotPresent",
                port: buildGameContainerPorts(ports),
                env: [
                  ...Object.entries(settings)
                    .filter(([name]) => !SECRET_ENVS.includes(name as (typeof SECRET_ENVS)[number]))
                    .sort(([a], [b]) => a.localeCompare(b))
                    .map(([name, value]) => ({ name, value })),
                  ...SECRET_ENVS.map((name) => ({
                    name,
                    valueFrom: {
                      secretKeyRef: {
                        name: SECRET_NAME,
                        key: name,
                        optional: true,
                      },
                    },
                  })),
                ],
                volumeMount: [{ name: "data", mountPath: "/palworld" }],
                resources: {
                  requests: {
                    cpu: config.cpuRequest || "2",
                    memory: config.memoryRequest || "8Gi",
                  },
                  limits: {
                    cpu: config.cpuLimit || "6",
                    memory: config.memoryLimit || "16Gi",
                  },
                },
                startupProbe: {
                  tcpSocket: [{ port: String(REST_PORT) }],
                  initialDelaySeconds: 30,
                  periodSeconds: 10,
                  timeoutSeconds: 5,
                  failureThreshold: Math.ceil(STARTUP_WINDOW_SECONDS / 10),
                },
                readinessProbe: {
                  tcpSocket: [{ port: String(REST_PORT) }],
                  periodSeconds: 15,
                  timeoutSeconds: 5,
                  failureThreshold: 3,
                },
                livenessProbe: {
                  tcpSocket: [{ port: String(REST_PORT) }],
                  periodSeconds: 30,
                  timeoutSeconds: 5,
                  failureThreshold: 5,
                },
              },
            ],
            volume: [
              {
                name: "data",
                persistentVolumeClaim: { claimName: dataPvc.metadata.name },
              },
            ],
          },
        },
      },
    });

    createGameServerService(this, "service", {
      namespace: namespaceName,
      serviceName: "palworld",
      selector,
      ports,
    });

    createAppProbe(this, "probe", {
      namespace: ns,
      serviceName: "palworld",
      servicePort: REST_PORT,
      module: "tcp_connect",
    });
  }
}
