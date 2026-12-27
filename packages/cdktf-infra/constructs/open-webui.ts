import { Construct, Namespace, AppDeployment, Service, PersistentVolumeClaim, defaultServiceType, exposeApp } from "../lib/native-app.js";
import { secretEnv, type SecretEnvEntry } from "../lib/app-secret.js";

export interface OpenWebUiConfig {
  readonly namespace?: string;
  readonly webRepo?: string;
  readonly webTag?: string;
  readonly openaiApiBaseUrl?: string;
  readonly openaiApiKey?: string;
  readonly serviceType?: string;
  readonly storage?: string;
  readonly enableWebSearch?: boolean;
  readonly webSearchEngine?: string;
  readonly webSearchApiKey?: string;
}

export class OpenWebUiApp extends Construct {
  constructor(scope: Construct, id: string, config: OpenWebUiConfig = {}) {
    super(scope, id);

    const namespaceName = config.namespace || "open-webui";
    const image = `${config.webRepo || "ghcr.io/open-webui/open-webui"}:${config.webTag && config.webTag !== 'latest' ? config.webTag : "main"}`;
    const storageSize = config.storage || "5Gi";
    const serviceType = config.serviceType || defaultServiceType();

    const ns = new Namespace(this, "ns", {
      metadata: {
        name: namespaceName,
      },
    });

    const dataPvc = new PersistentVolumeClaim(this, "data-pvc", {
      metadata: {
        name: "open-webui-data",
        namespace: ns.metadata.name,
      },
      spec: {
        accessModes: ["ReadWriteOnce"],
        resources: {
          requests: {
            storage: storageSize,
          },
        },
      },
      waitUntilBound: false,
    });

    const env: ({ name: string; value: string } | SecretEnvEntry)[] = [
      { name: "ENABLE_OLLAMA_API", value: "false" },
      { name: "ENABLE_OPENAI_API", value: "true" },
      ...secretEnv(this, ns.metadata.name, "open-webui-secrets", { OPENAI_API_KEY: config.openaiApiKey || "not-needed" }),
    ];
    if (config.openaiApiBaseUrl) {
      env.push({ name: "OPENAI_API_BASE_URL", value: config.openaiApiBaseUrl });
    }

    const enableWebSearch = config.enableWebSearch !== false;
    const webSearchEngine = config.webSearchEngine || "duckduckgo";
    env.push({ name: "ENABLE_WEB_SEARCH", value: enableWebSearch ? "true" : "false" });
    if (enableWebSearch) {
      env.push({ name: "WEB_SEARCH_ENGINE", value: webSearchEngine });
      if (config.webSearchApiKey) {
        const apiKeyEnvVar: Record<string, string> = {
          tavily: "TAVILY_API_KEY",
          brave: "BRAVE_SEARCH_API_KEY",
          serper: "SERPER_API_KEY",
          bing: "BING_SEARCH_V7_SUBSCRIPTION_KEY",
        };
        const varName = apiKeyEnvVar[webSearchEngine];
        if (varName) env.push({ name: varName, value: config.webSearchApiKey });
      }
    }

    new AppDeployment(this, "open-webui-deployment", {
      waitForRollout: false,
      metadata: {
        name: "open-webui",
        namespace: ns.metadata.name,
        labels: { app: `open-webui-${id}` },
      },
      spec: {
        replicas: "1",
        selector: {
          matchLabels: { app: `open-webui-${id}` },
        },
        template: {
          metadata: {
            labels: { app: `open-webui-${id}` },
          },
          spec: {
            container: [
              {
                name: "open-webui",
                image,
                env,
                port: [{ containerPort: 8080 }],
                resources: {
                  limits: { cpu: "2", memory: "2G" },
                  requests: { cpu: "250m", memory: "512M" },
                },
                volumeMount: [{ name: "data", mountPath: "/app/backend/data" }],
                startupProbe: {
                  httpGet: { path: "/health", port: "8080" },
                  periodSeconds: 5,
                  failureThreshold: 60,
                },
                livenessProbe: {
                  httpGet: { path: "/health", port: "8080" },
                  periodSeconds: 15,
                  failureThreshold: 3,
                },
                readinessProbe: {
                  httpGet: { path: "/health", port: "8080" },
                  periodSeconds: 10,
                  failureThreshold: 3,
                },
              },
            ],
            volume: [
              {
                name: "data",
                persistentVolumeClaim: {
                  claimName: dataPvc.metadata.name,
                },
              },
            ],
          },
        },
      },
    });

    new Service(this, "open-webui-service", {
      metadata: {
        name: "open-webui",
        namespace: ns.metadata.name,
      },
      spec: {
        type: serviceType,
        selector: { app: `open-webui-${id}` },
        port: [{ port: 8080, targetPort: "8080" }],
      },
    });

    exposeApp(this, {
      namespace: ns,
      serviceName: "open-webui",
      servicePort: 8080,
    });
  }
}
