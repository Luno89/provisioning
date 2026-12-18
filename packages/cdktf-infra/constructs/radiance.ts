import { Construct } from "constructs";
import { Namespace } from "../.gen/providers/kubernetes/namespace/index.js";
import { ConfigMap } from "../.gen/providers/kubernetes/config-map/index.js";
import { Service } from "../.gen/providers/kubernetes/service/index.js";
import { AppDeployment } from "../lib/app-deployment.js";
import { exposeApp } from "../lib/app-ingress.js";
import { secretEnv } from "../lib/app-secret.js";
import { modelFolderOf, workloadNameOf } from "../lib/model-server-pod.js";
import { defaultServiceType } from "../lib/service-type.js";

export interface RadianceConfig {
  readonly image: string;
  readonly namespace: string;
  readonly model?: string;
  readonly file?: string | undefined;
  readonly gpuCount?: number;
  readonly gpuResource?: string | undefined;
  readonly cachePvc?: string;
  readonly apiKey?: string;
  readonly maxModelLen?: number;
  readonly kvCacheDtype?: string;
  readonly maxNumSeqs?: number;
  readonly serviceType?: string;
}

export const RADIANCE_PORT = 8000;
const CONFIG_DIR = "/etc/radiance";
const MODELS_DIR = "/models";
const LONGEST_LOAD_TIMEOUT = "999999999999h";

export class RadianceApp extends Construct {
  constructor(scope: Construct, id: string, config: RadianceConfig) {
    super(scope, id);

    if (config.gpuCount === undefined || config.gpuCount < 1) throw new Error("Radiance needs to be told how many GPUs it uses, 1 or more: Koala runs no model on CPU");
    const gpuCount = config.gpuCount;
    if (!config.gpuResource) throw new Error(`Radiance on ${gpuCount} GPU${gpuCount === 1 ? "" : "s"} needs to be told the resource its device plugin offers them under`);
    const model = config.model?.trim();
    if (!model) throw new Error("Radiance was given no model to serve");
    const file = config.file?.trim();
    if (!file) throw new Error(`Radiance was given no .rad file of ${model} to serve`);
    if (!file.endsWith(".rad")) throw new Error(`Radiance serves a .rad file, and was given ${file}`);
    if (!config.apiKey) throw new Error("Radiance was given no API key, and it refuses to serve without the one its settings name");

    const name = `${workloadNameOf(config.namespace)}-radiance`;
    const cacheHostPath = config.cachePvc
      ? (config.cachePvc.startsWith("/") ? config.cachePvc : `/var/lib/rancher/${config.cachePvc}`)
      : "/var/lib/rancher/radiance-model-cache";

    const served = {
      server: { host: "::", port: RADIANCE_PORT, "api-key-env": "RADIANCE_API_KEY" },
      scheduler: { "load-timeout": LONGEST_LOAD_TIMEOUT },
      models: {
        [model]: {
          model: `${MODELS_DIR}/${modelFolderOf(`${model}/${file}`)}/${file}`,
          tp: gpuCount,
          ...(config.maxModelLen !== undefined ? { "max-model-len": config.maxModelLen } : {}),
          ...(config.kvCacheDtype ? { "kv-cache-dtype": config.kvCacheDtype } : {}),
          ...(config.maxNumSeqs !== undefined ? { "max-num-seqs": config.maxNumSeqs } : {}),
        },
      },
    };

    const ns = new Namespace(this, "ns", { metadata: { name: config.namespace } });
    const settings = new ConfigMap(this, "config", {
      metadata: { name: `${name}-config`, namespace: ns.metadata.name },
      data: { "radiance.yaml": JSON.stringify(served, null, 2) },
    });
    const keyEnv = secretEnv(this, ns.metadata.name, `${name}-api-key`, { RADIANCE_API_KEY: config.apiKey });
    const gpus = { [config.gpuResource]: String(gpuCount) };

    new AppDeployment(this, "deployment", {
      waitForRollout: false,
      metadata: { name, namespace: ns.metadata.name, labels: { app: name } },
      spec: {
        replicas: "1",
        strategy: { type: "Recreate" },
        selector: { matchLabels: { app: name } },
        template: {
          metadata: { labels: { app: name } },
          spec: {
            enableServiceLinks: false,
            container: [{
              name: "radiance",
              image: config.image,
              args: ["--config", `${CONFIG_DIR}/radiance.yaml`],
              env: keyEnv,
              port: [{ containerPort: RADIANCE_PORT }],
              resources: { limits: { ...gpus }, requests: { cpu: "2", memory: "6G", ...gpus } },
              securityContext: { seccompProfile: { type: "Unconfined" }, runAsGroup: "44", capabilities: { add: ["IPC_LOCK"] } },
              readinessProbe: { httpGet: { path: "/health", port: String(RADIANCE_PORT) }, periodSeconds: 10, timeoutSeconds: 15, failureThreshold: 3 },
              volumeMount: [
                { name: "radiance-config", mountPath: CONFIG_DIR, readOnly: true },
                { name: "model-cache", mountPath: MODELS_DIR, readOnly: true },
              ],
            }],
            volume: [
              { name: "radiance-config", configMap: { name: settings.metadata.name } },
              { name: "model-cache", hostPath: { path: cacheHostPath, type: "Directory" } },
            ],
          },
        },
      },
    });

    new Service(this, "service", {
      metadata: { name, namespace: ns.metadata.name },
      spec: { type: config.serviceType ?? defaultServiceType(), selector: { app: name }, port: [{ port: RADIANCE_PORT, targetPort: String(RADIANCE_PORT) }] },
      waitForLoadBalancer: false,
    });

    exposeApp(this, { namespace: ns, serviceName: name, servicePort: RADIANCE_PORT, hostname: `${config.namespace}.apps.local`, path: "/health" });
  }
}
