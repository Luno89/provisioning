import { Construct } from "constructs";
import { ConfigMapV1 } from "../.gen/providers/kubernetes/config-map-v1/index.js";

const DASHBOARD_LABEL = { grafana_dashboard: "1" };

const DATASOURCE_LABEL = { grafana_datasource: "1" };

function appOverviewDashboard(): object {
  return {
    title: "App Overview",
    uid: "app-overview",
    tags: ["provisioning-platform"],
    timezone: "browser",
    schemaVersion: 39,
    version: 1,
    time: { from: "now-1h", to: "now" },
    refresh: "30s",
    templating: {
      list: [
        {
          name: "namespace",
          type: "query",
          datasource: { type: "prometheus", uid: "prometheus" },
          query: { query: "label_values(kube_pod_info, namespace)", refId: "namespace" },
          current: {},
          includeAll: false,
          multi: false,
        },
      ],
    },
    panels: [
      {
        id: 1,
        title: "Pod Restarts",
        type: "timeseries",
        datasource: { type: "prometheus", uid: "prometheus" },
        gridPos: { h: 8, w: 12, x: 0, y: 0 },
        targets: [
          {
            expr: 'sum by (pod) (kube_pod_container_status_restarts_total{namespace="$namespace"})',
            legendFormat: "{{pod}}",
            refId: "A",
          },
        ],
      },
      {
        id: 2,
        title: "CPU Usage",
        type: "timeseries",
        datasource: { type: "prometheus", uid: "prometheus" },
        gridPos: { h: 8, w: 12, x: 12, y: 0 },
        fieldConfig: { defaults: { unit: "short" }, overrides: [] },
        targets: [
          {
            expr: 'sum by (pod) (rate(container_cpu_usage_seconds_total{namespace="$namespace", container!=""}[5m]))',
            legendFormat: "{{pod}}",
            refId: "A",
          },
        ],
      },
      {
        id: 3,
        title: "Memory Usage",
        type: "timeseries",
        datasource: { type: "prometheus", uid: "prometheus" },
        gridPos: { h: 8, w: 12, x: 0, y: 8 },
        fieldConfig: { defaults: { unit: "bytes" }, overrides: [] },
        targets: [
          {
            expr: 'sum by (pod) (container_memory_working_set_bytes{namespace="$namespace", container!=""})',
            legendFormat: "{{pod}}",
            refId: "A",
          },
        ],
      },
      {
        id: 4,
        title: "Request Rate (via Traefik)",
        type: "timeseries",
        datasource: { type: "prometheus", uid: "prometheus" },
        gridPos: { h: 8, w: 12, x: 12, y: 8 },
        fieldConfig: { defaults: { unit: "reqps" }, overrides: [] },
        targets: [
          {
            expr: 'sum by (code) (rate(traefik_service_requests_total{exported_service=~"$namespace-.*"}[5m]))',
            legendFormat: "HTTP {{code}}",
            refId: "A",
          },
        ],
      },
      {
        id: 5,
        title: "5xx Error Rate (via Traefik)",
        type: "timeseries",
        datasource: { type: "prometheus", uid: "prometheus" },
        gridPos: { h: 8, w: 12, x: 0, y: 16 },
        fieldConfig: { defaults: { unit: "reqps" }, overrides: [] },
        targets: [
          {
            expr: 'sum(rate(traefik_service_requests_total{exported_service=~"$namespace-.*", code=~"5.."}[5m]))',
            legendFormat: "5xx",
            refId: "A",
          },
        ],
      },
      {
        id: 6,
        title: "p95 Request Latency (via Traefik)",
        type: "timeseries",
        datasource: { type: "prometheus", uid: "prometheus" },
        gridPos: { h: 8, w: 12, x: 12, y: 16 },
        fieldConfig: { defaults: { unit: "s" }, overrides: [] },
        targets: [
          {
            expr: 'histogram_quantile(0.95, sum by (le) (rate(traefik_service_request_duration_seconds_bucket{exported_service=~"$namespace-.*"}[5m])))',
            legendFormat: "p95",
            refId: "A",
          },
        ],
      },
      {
        id: 7,
        title: "Probe Status",
        type: "stat",
        datasource: { type: "prometheus", uid: "prometheus" },
        gridPos: { h: 8, w: 12, x: 0, y: 24 },
        fieldConfig: {
          defaults: {
            mappings: [
              { type: "value", options: { "0": { text: "DOWN", color: "red" }, "1": { text: "UP", color: "green" } } },
            ],
            thresholds: { mode: "absolute", steps: [{ value: 0, color: "red" }, { value: 1, color: "green" }] },
          },
          overrides: [],
        },
        targets: [
          {
            expr: 'probe_success{namespace="$namespace"}',
            legendFormat: "{{app}}",
            refId: "A",
          },
        ],
      },
    ],
  };
}

function temporalHealthDashboard(): object {
  return {
    title: "Temporal Workflow Health",
    uid: "temporal-workflow-health",
    tags: ["provisioning-platform"],
    timezone: "browser",
    schemaVersion: 39,
    version: 1,
    time: { from: "now-1h", to: "now" },
    refresh: "30s",
    panels: [
      {
        id: 1,
        title: "Workflow Completions",
        type: "timeseries",
        datasource: { type: "prometheus", uid: "prometheus" },
        gridPos: { h: 8, w: 12, x: 0, y: 0 },
        targets: [
          {
            expr: 'sum by (task_queue) (rate(temporal_workflow_completed{}[5m]))',
            legendFormat: "{{task_queue}} completed",
            refId: "A",
          },
          {
            expr: 'sum by (task_queue) (rate(temporal_workflow_failed{}[5m]))',
            legendFormat: "{{task_queue}} failed",
            refId: "B",
          },
        ],
      },
      {
        id: 2,
        title: "Activity Failures",
        type: "timeseries",
        datasource: { type: "prometheus", uid: "prometheus" },
        gridPos: { h: 8, w: 12, x: 12, y: 0 },
        targets: [
          {
            expr: 'sum by (task_queue, activity_type) (rate(temporal_activity_execution_failed{}[5m]))',
            legendFormat: "{{task_queue}}/{{activity_type}}",
            refId: "A",
          },
        ],
      },
      {
        id: 3,
        title: "Workflow End-to-End Latency (p95)",
        type: "timeseries",
        datasource: { type: "prometheus", uid: "prometheus" },
        gridPos: { h: 8, w: 12, x: 0, y: 8 },
        fieldConfig: { defaults: { unit: "ms" }, overrides: [] },
        targets: [
          {
            expr: 'histogram_quantile(0.95, sum by (le, task_queue) (rate(temporal_workflow_endtoend_latency_bucket{}[5m])))',
            legendFormat: "{{task_queue}}",
            refId: "A",
          },
        ],
      },
      {
        id: 4,
        title: "Active Pollers",
        type: "timeseries",
        datasource: { type: "prometheus", uid: "prometheus" },
        gridPos: { h: 8, w: 12, x: 12, y: 8 },
        targets: [
          {
            expr: "temporal_num_pollers",
            legendFormat: "{{task_queue}}/{{poller_type}}",
            refId: "A",
          },
        ],
      },
    ],
  };
}

export class DashboardsStack extends Construct {
  constructor(scope: Construct, id: string, namespace: string) {
    super(scope, id);

    new ConfigMapV1(this, "app-overview-dashboard", {
      metadata: {
        name: "dashboard-app-overview",
        namespace,
        labels: DASHBOARD_LABEL,
      },
      data: {
        "app-overview.json": JSON.stringify(appOverviewDashboard()),
      },
    });

    new ConfigMapV1(this, "temporal-health-dashboard", {
      metadata: {
        name: "dashboard-temporal-workflow-health",
        namespace,
        labels: DASHBOARD_LABEL,
      },
      data: {
        "temporal-workflow-health.json": JSON.stringify(temporalHealthDashboard()),
      },
    });

    new ConfigMapV1(this, "loki-datasource", {
      metadata: {
        name: "datasource-loki",
        namespace,
        labels: DATASOURCE_LABEL,
      },
      data: {
        "loki.yaml": [
          "apiVersion: 1",
          "datasources:",
          "  - name: Loki",
          "    type: loki",
          "    access: proxy",
          "    url: http://loki.monitoring.svc.cluster.local:3100",
          "    isDefault: false",
          "    jsonData:",
          "      maxLines: 1000",
        ].join("\n"),
      },
    });
  }
}
