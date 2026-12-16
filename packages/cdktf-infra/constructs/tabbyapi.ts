import { Construct } from "constructs";
import { exposeApp } from "../lib/app-ingress.js";
import { Namespace } from "../.gen/providers/kubernetes/namespace/index.js";
import { secretEnv, type SecretEnvEntry } from "../lib/app-secret.js";
import { AppDeployment } from "../lib/app-deployment.js";
import { type DeploymentSpecTemplateSpecContainer } from "../.gen/providers/kubernetes/deployment/index.js";
import { modelServerPod } from "../lib/model-server-pod.js";
import { Service } from "../.gen/providers/kubernetes/service/index.js";
import { defaultServiceType } from "../lib/service-type.js";

export interface TabbyApiConfig {
  readonly namespace?: string;
  readonly model?: string;
  readonly revision?: string;
  readonly gpuCount?: number;
  readonly modelSizeBytes?: number;
  readonly hfToken?: string;
  readonly cachePvc?: string;
  readonly serviceType?: string;
  readonly image: string;
  readonly shmSize?: string;
  readonly cpuLimit?: string;
  readonly memoryLimit?: string;
  readonly cacheMode?: string;
  readonly maxSeqLen?: number;
  readonly maxBatchSize?: number;
  readonly reasoning?: boolean;
  readonly toolFormat?: string;
  readonly inlineModelLoading?: boolean;
  readonly disableAuth?: boolean;
  readonly extraEnv?: string;
}

export class TabbyApiApp extends Construct {
  constructor(scope: Construct, id: string, config: TabbyApiConfig) {
    super(scope, id);

    const namespaceName = config.namespace || "tabbyapi";
    const modelRepo = config.model?.trim();
    if (!modelRepo) throw new Error('TabbyAPI needs to be told the model it serves');
    const revision = config.revision;
    if (config.gpuCount === undefined || config.gpuCount < 1) throw new Error('TabbyAPI needs to be told how many GPUs it uses, 1 or more: Koala runs no model on CPU');
    const gpuCount = config.gpuCount;
    const hfToken = config.hfToken || "";
    const cacheHostPath = config.cachePvc
      ? (config.cachePvc.startsWith('/') ? config.cachePvc : `/var/lib/rancher/${config.cachePvc}`)
      : "/var/lib/rancher/tabbyapi-model-cache";
    if (!config.modelSizeBytes && !(config.shmSize && config.memoryLimit)) {
      throw new Error("TabbyAPI's memory cannot be sized: neither the model's size nor a memory limit and shared memory were given");
    }
    const shardGiB = config.modelSizeBytes ? (config.modelSizeBytes / 1e9 / Math.max(gpuCount, 1)) * 1.15 : 0;
    const shmSize = config.shmSize || `${Math.max(4, Math.ceil(shardGiB))}Gi`;
    const cpuLimit = config.cpuLimit || "10";
    const maxSeqLen = config.maxSeqLen !== undefined ? config.maxSeqLen : 262144;
    const seqLenFactor = maxSeqLen > 65536 ? 1.5 : (maxSeqLen > 32768 ? 1.25 : 1.0);
    const memoryLimit = config.memoryLimit || `${Math.max(32, Math.ceil((shardGiB * seqLenFactor) + 12))}G`;

    const serviceType = config.serviceType || defaultServiceType();

    const imageName = config.image;

    const gpuResources = { 'nvidia.com/gpu': String(gpuCount) };

    const folderName = `${modelRepo}${revision ? `--${revision}` : ''}`
      .toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');

    const modelDir = `/app/models/${folderName}`;
    const downloadCmd = [
      `if [ ! -f "${modelDir}.complete" ]; then`,
      `  rm -rf "${modelDir}";`,
      [
        `python3 main.py download ${modelRepo}`,
        `--folder-name ${folderName}`,
        ...(revision ? [`--revision ${revision}`] : []),
        ...(hfToken ? [`--token "$HF_TOKEN"`] : []),
      ].join(' ') + `;`,
      `if [ -f "${modelDir}/config.json" ]; then touch "${modelDir}.complete"; else echo "TabbyAPI's downloader did not produce ${modelDir}/config.json — see the error logged above (bad --revision, missing/invalid HF token for a gated repo, or a network failure are the usual causes). Cache NOT marked complete, will retry on next start." >&2; exit 1; fi`,
      `fi`,
    ].join(' ');

    const ns = new Namespace(this, "ns", {
      metadata: {
        name: namespaceName,
      },
    });

    const sanitizedName = namespaceName.toLowerCase().replace(/[^a-z0-9]/g, '-').replace(/-+/g, '-').replace(/^-|-$/g, '');

    const envVars: ({ name: string; value: string } | SecretEnvEntry)[] = [
      { name: "TABBY_NETWORK_HOST", value: "0.0.0.0" },
      { name: "TABBY_NETWORK_PORT", value: "5000" },
      { name: "TABBY_NETWORK_DISABLE_AUTH", value: config.disableAuth === false ? 'false' : 'true' },
      { name: "TABBY_MODEL_MODEL_DIR", value: "/app/models" },
      { name: "TABBY_MODEL_MODEL_NAME", value: folderName },
      { name: "TABBY_MODEL_INLINE_MODEL_LOADING", value: config.inlineModelLoading ? 'true' : 'false' },
      ...(gpuCount > 1 ? [{ name: "TABBY_MODEL_TENSOR_PARALLEL", value: "true" }] : []),
      ...(config.cacheMode ? [{ name: "TABBY_MODEL_CACHE_MODE", value: config.cacheMode }] : []),
      ...(config.maxSeqLen !== undefined ? [{ name: "TABBY_MODEL_MAX_SEQ_LEN", value: String(config.maxSeqLen) }] : []),
      ...(config.maxBatchSize !== undefined ? [{ name: "TABBY_MODEL_MAX_BATCH_SIZE", value: String(config.maxBatchSize) }] : []),
      ...(config.reasoning ? [{ name: "TABBY_MODEL_REASONING", value: "true" }] : []),
      ...(config.toolFormat ? [{ name: "TABBY_MODEL_TOOL_FORMAT", value: config.toolFormat }] : []),
      ...secretEnv(this, ns.metadata.name, "hf-token-secret", { HF_TOKEN: hfToken, HUGGING_FACE_HUB_TOKEN: hfToken }),
    ];

    if (config.extraEnv) {
      for (const line of config.extraEnv.split('\n')) {
        const trimmed = line.trim();
        if (!trimmed || trimmed.startsWith('#')) continue;
        const eq = trimmed.indexOf('=');
        if (eq === -1) continue;
        envVars.push({ name: trimmed.slice(0, eq).trim(), value: trimmed.slice(eq + 1).trim() });
      }
    }

    const pythonDevInstallCmd = `(apt-get update -qq && apt-get install -y -qq python3-dev >/dev/null 2>&1) || echo "WARNING: could not install python3-dev — Triton/fla kernels will fall back to CPU, which is severe for hybrid linear-attention models" >&2`;

    const containerSpec: DeploymentSpecTemplateSpecContainer = {
      name: "tabbyapi",
      image: imageName,
      command: ["/bin/sh", "-c"],
      args: [`${pythonDevInstallCmd} && ${downloadCmd} && exec python3 main.py --host 0.0.0.0`],
      env: envVars,
      port: [
        {
          containerPort: 5000,
        },
      ],
      resources: {
        limits: {
          cpu: cpuLimit,
          memory: memoryLimit,
          ...gpuResources,
        },
        requests: {
          cpu: "2",
          memory: "6G",
          ...gpuResources,
        },
      },
      volumeMount: [
        {
          name: "model-cache",
          mountPath: "/app/models",
        },
        {
          name: "shm",
          mountPath: "/dev/shm",
        },
      ],
      readinessProbe: {
        httpGet: {
          path: "/health",
          port: "5000",
        },
        timeoutSeconds: 15,
        periodSeconds: 10,
        failureThreshold: 3,
      },
    };

    const podSpec = modelServerPod(containerSpec, cacheHostPath, shmSize);

    new AppDeployment(this, "tabbyapi-deployment", {
      waitForRollout: false,
      metadata: {
        name: `${sanitizedName}-tabbyapi`,
        namespace: ns.metadata.name,
        labels: {
          app: `${sanitizedName}-tabbyapi`,
        },
      },
      spec: {
        replicas: "1",
        strategy: { type: "Recreate" },
        progressDeadlineSeconds: 3630,
        selector: {
          matchLabels: {
            app: `${sanitizedName}-tabbyapi`,
          },
        },
        template: {
          metadata: {
            labels: {
              app: `${sanitizedName}-tabbyapi`,
            },
          },
          spec: podSpec,
        },
      },
    });

    new Service(this, "tabbyapi-service", {
      metadata: {
        name: `${sanitizedName}-tabbyapi`,
        namespace: ns.metadata.name,
      },
      spec: {
        type: serviceType,
        selector: {
          app: `${sanitizedName}-tabbyapi`,
        },
        port: [
          {
            port: 5000,
            targetPort: "5000",
          },
        ],
      },
      waitForLoadBalancer: false,
    });

    exposeApp(this, {
      namespace: ns,
      serviceName: `${sanitizedName}-tabbyapi`,
      servicePort: 5000,
      hostname: `${namespaceName}.apps.local`,
      path: "/health",
    });
  }
}
