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

/**
 * ClusterStack manages the infrastructure provisioning (e.g. k3d, EKS) plus the pieces every
 * downstream construct can depend on: the Prometheus Operator CRDs (via MonitoringStack's
 * kube-prometheus-stack release) and the "monitoring" namespace itself.
 */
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

    // Ordering is load-bearing, not cosmetic: Traefik's chart renders a ServiceMonitor that needs
    // the monitoring.coreos.com/v1 CRDs kube-prometheus-stack installs. Terraform would otherwise
    // apply the two Helm releases in parallel and Traefik's render fails outright — see
    // IngressStack's constructor doc.
    const existing = clusterExistingFrom(process.env);
    const monitoring = process.env.CLUSTER_MONITORING === "crds"
      ? new OperatorCrdsStack(this, "monitoring", existing)
      : process.env.CLUSTER_MONITORING === "agent"
        ? new AgentMonitoringStack(this, "monitoring", metricsSending(), existing)
        : new MonitoringStack(this, "monitoring", existing);
    if (process.env.CLUSTER_INGRESS !== "existing") new IngressStack(this, "ingress", existing, [monitoring.prometheusRelease]);
  }
}

/**
 * ObservabilityStack holds everything that can only be applied *after* ClusterStack has actually
 * finished — not just "after" in dependency-declaration terms, but after a real, separate
 * `terraform apply` has completed. Every resource here either creates something inside the
 * "monitoring" namespace (DashboardsStack's ConfigMaps, LoggingStack's NetworkPolicy) or is a
 * `kubernetes_manifest` CRD instance (AlertingStack's PrometheusRule) — and the Kubernetes
 * provider's `kubernetes_manifest` resource resolves the target CRD's schema (GVK) at *plan*
 * time, before anything in that same `terraform apply` has been created yet. `depends_on` /
 * CDKTF's `node.addDependency` only control *apply-time ordering* between resources already in
 * the same plan — they do nothing for a plan-time lookup against the live cluster's current (pre
 * -apply) state. Confirmed live: even with an explicit `node.addDependency(monitoring)`, applying
 * ClusterStack and this stack's resources together in one `cdktf deploy` still failed identically
 * — "no matches for kind PrometheusRule in group monitoring.coreos.com" — because at plan time,
 * within that single apply, the CRD genuinely didn't exist in the cluster yet. This only ever
 * worked in earlier testing because those runs happened against a cluster that already had the
 * CRDs installed from a prior, separate apply. Two real, sequential `cdktf deploy` invocations —
 * this stack applied only after ClusterStack's has fully completed — is the actual fix (see
 * ProvisionClusterActivity.ts / ensure-cluster-stack.ts, both updated to deploy this stack right
 * after ClusterStack).
 */
class ObservabilityStack extends TerraformStack {
  constructor(scope: Construct, id: string) {
    super(scope, id);
    initK8sProvider(this);

    // "monitoring" matches MonitoringStack's own hardcoded namespace name (ClusterStack, applied
    // first) — Grafana's dashboard sidecar watches ConfigMaps by label across all namespaces (see
    // dashboards.ts), so this doesn't strictly have to live in the same namespace, but keeping
    // platform-owned resources together avoids scattering them for no reason.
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
