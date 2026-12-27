import { App, TerraformStack } from "cdktf";
import { Construct } from "constructs";
import { AppStack } from "./app-stack.js";
import { OperatorCrdsStack } from "./constructs/operator-crds.js";
import { AgentMonitoringStack, type MetricsSending } from "./constructs/monitoring-agent.js";
import { MonitoringStack } from "./constructs/monitoring.js";
import { IngressStack } from "./constructs/ingress.js";
import { keepState } from "./lib/state.js";
import { DashboardsStack } from "./constructs/dashboards.js";
import { BlackboxExporterStack } from "./constructs/blackbox-exporter.js";
import { AlertingStack } from "./constructs/alerting.js";
import { LoggingStack } from "./constructs/logging.js";
import { TelemetryStack } from "./constructs/telemetry.js";
import { KoalaDashboardsStack } from "./constructs/koala-dashboards.js";
import { K8sProviderService, kubeconfigFrom } from "./lib/k8s-provider-service.js";
import { platformService } from "./constructs/platform-services.js";
import { clusterExistingFrom, platformSettingsFrom } from "./lib/platform-settings.js";

function initK8sProvider(scope: Construct): void {
  K8sProviderService.initialize(scope, { kubeconfigPath: kubeconfigFrom(process.env, "KUBECONFIG_PATH") });
}

function metricsSending(): MetricsSending {
  const named = { url: "REMOTE_WRITE_URL", tokenUrl: "METRICS_TOKEN_URL", resource: "METRICS_RESOURCE" } as const;
  const missing = Object.values(named).filter((name) => !process.env[name]);
  if (missing.length > 0) throw new Error(`a machine's cluster sends its metrics with a token from root, and ${missing.join(", ")} is not set`);
  return { url: process.env[named.url]!, tokenUrl: process.env[named.tokenUrl]!, resource: process.env[named.resource]! };
}

class ClusterStack extends TerraformStack {
  constructor(scope: Construct, id: string) {
    super(scope, id);
    initK8sProvider(this);

    const existing = clusterExistingFrom(process.env);
    const monitoring = process.env.CLUSTER_MONITORING === "crds"
      ? new OperatorCrdsStack(this, "monitoring", existing)
      : process.env.CLUSTER_MONITORING === "agent"
        ? new AgentMonitoringStack(this, "monitoring", metricsSending(), existing)
        : new MonitoringStack(this, "monitoring", existing);
    if (process.env.CLUSTER_INGRESS !== "existing") new IngressStack(this, "ingress", existing, [monitoring.prometheusRelease]);
  }
}

class ObservabilityStack extends TerraformStack {
  constructor(scope: Construct, id: string) {
    super(scope, id);
    initK8sProvider(this);

    new DashboardsStack(this, "dashboards", "monitoring");
    new BlackboxExporterStack(this, "blackbox-exporter");
    new AlertingStack(this, "alerting");
    new LoggingStack(this, "logging");
    new TelemetryStack(this, "telemetry", "monitoring");
    new KoalaDashboardsStack(this, "koala-dashboards", "monitoring");
  }
}

class PlatformStack extends TerraformStack {
  constructor(scope: Construct, id: string, settings: ReturnType<typeof platformSettingsFrom>) {
    super(scope, id);
    initK8sProvider(this);
    platformService(this, settings.name, settings.inputs);
  }
}

function synthStacks(env: NodeJS.ProcessEnv): void {
  const app = new App();
  const stackType = env.STACK_TYPE;
  const clusterName = env.CLUSTER_NAME || "dev-cluster";
  const deploymentId = env.DEPLOYMENT_ID || 'default';

  if (stackType === "cluster") {
    new ClusterStack(app, clusterName);
    new ObservabilityStack(app, `${clusterName}-observability`);
  } else if (stackType === "app") {
    new AppStack(app, `app-${clusterName}-${deploymentId}`);
  } else if (stackType === "platform") {
    const platform = platformSettingsFrom(env);
    new PlatformStack(app, `platform-${platform.name}`, platform);
  }

  keepState(app, env);
  app.synth();
}

synthStacks(process.env);
