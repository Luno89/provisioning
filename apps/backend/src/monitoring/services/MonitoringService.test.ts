import { containing } from '../../platform/lib/test-matchers.js';
import { at } from '../../platform/lib/json-shapes.js';
import { beforeEach, describe, expect, it } from 'vitest';
import { mock, type MockProxy } from 'vitest-mock-extended';
import { memoryDatabase } from '../../platform/testing/memory-database.js';
import type { Database } from '../../platform/lib/db-interface.js';
import { asPerson, principalOf } from '../../platform/lib/permissions.js';
import type { ClusterMetadata, DeploymentMetadata } from '../../platform/lib/types.js';
import { appQuery, appWindowQuery, clusterListQuery, clusterQuery, koalaQuery, koalaServicesQuery, type AppSubject } from '../lib/monitoring-questions.js';
import { RULE_LABEL, alertSpec, koalaAlertExpression, type AlertSpec, type PromAlert } from '../lib/monitoring-alerts.js';
import { inCluster, OWN_SERIES } from '../lib/cluster-scope.js';
import { MonitoringService, type MonitoringDeps, type PrometheusClient, type Sample } from './MonitoringService.js';

const NOW = new Date('2026-10-17T12:00:00Z');
const ME = principalOf({ id: 'me' }, { role: 'instance', instanceOwnerId: 'me' });
const SOMEONE = asPerson('someone');

const koalas: ClusterMetadata = { id: 'machine-koala', name: 'koala', machineId: 'koala', status: 'healthy', ownerId: 'me' } as ClusterMetadata;
const remote: ClusterMetadata = { id: 'c-remote', name: 'shop-box', machineId: 'shop-box', status: 'healthy', ownerId: 'me' } as ClusterMetadata;

const dep = (fields: Partial<DeploymentMetadata> & { id: string; name: string }): DeploymentMetadata =>
  ({ clusterId: koalas.id, strategy: 'native', appType: 'audiobookshelf', ownerId: 'me', status: 'running', createdAt: 'then', ...fields }) as DeploymentMetadata;

interface ScriptedPrometheus {
  client: MockProxy<PrometheusClient>;
  answers: Map<string, Sample[]>;
  series: Map<string, Array<[number, number]>>;
  firing: PromAlert[];
  set(query: string | undefined, value: number, metric?: Record<string, string>): ScriptedPrometheus;
  scoped(query: string): string;
}

function scriptedPrometheus(scope?: string): ScriptedPrometheus {
  const client = mock<PrometheusClient>();
  const script: ScriptedPrometheus = {
    client,
    answers: new Map<string, Sample[]>(),
    series: new Map<string, Array<[number, number]>>(),
    firing: [],
    scoped: (query) => (scope === undefined ? query : inCluster(query, scope)),
    set(query, value, metric = {}) {
      if (query) script.answers.set(script.scoped(query), [{ metric, value }]);
      return script;
    },
  };
  client.query.mockImplementation(async (query) => script.answers.get(query) ?? []);
  client.range.mockImplementation(async (query) => script.series.get(query) ?? []);
  client.alerts.mockImplementation(async () => script.firing);
  return script;
}

const healthyApp = (prom: ScriptedPrometheus, subject: AppSubject) => {
  prom.set(`kube_service_info{namespace=${JSON.stringify(subject.namespace)}}`, 1, { service: subject.services?.[0] ?? 'web' });
  prom.set(appQuery('probed', subject), 1).set(appQuery('up', subject), 1).set(appQuery('responseSeconds', subject), 0.2)
    .set(appQuery('podsRunning', subject), 1).set(appQuery('memoryBytes', subject), 100).set(appQuery('memoryLimitBytes', subject), 1000)
    .set(appWindowQuery('uptime', subject, 86_400), 1).set(appWindowQuery('restarts', subject, 86_400), 0);
};

let db: Database;
let prom: ScriptedPrometheus;
let remoteProm: ScriptedPrometheus | undefined;
let kubectl: string[][];
let applied: string[];
let helm: string[][];
let prometheusResource: Record<string, unknown>;
let releases: Array<Record<string, string>>;
let traefikValues: Record<string, unknown>;
let helmChartConfig: string;
let telemetryInstalled: boolean;
let monitoring: MonitoringService;
let deps: () => MonitoringDeps;

beforeEach(() => {
  db = memoryDatabase();
  prom = scriptedPrometheus(OWN_SERIES).set('vector(1)', 1);
  remoteProm = undefined;
  kubectl = [];
  applied = [];
  helm = [];
  prometheusResource = { spec: { retention: '10d' } };
  releases = [{ name: 'kube-prometheus-stack', namespace: 'monitoring', chart: 'kube-prometheus-stack-79.1.0' }];
  traefikValues = {};
  helmChartConfig = '';
  telemetryInstalled = true;
  deps = (): MonitoringDeps => ({
    store: db,
    ownCluster: async () => koalas,
    ownClusterId: () => koalas.id,
    prometheus: async (cluster) => {
      if (cluster.id === koalas.id) return prom.client;
      if (remoteProm) return remoteProm.client;
      throw new Error('connection refused');
    },
    kubectl: async (cluster, args) => {
      kubectl.push([cluster.id, ...args]);
      if (args[0] === 'get' && args[1] === 'prometheus') return JSON.stringify(prometheusResource);
      if (args[0] === 'get' && args[1] === 'service') return cluster.id === remote.id || !telemetryInstalled && args[2] !== 'kube-prometheus-stack-prometheus' ? '' : `service/${args[2]}`;
      if (args[0] === 'get' && args[1] === 'helmchartconfig') return helmChartConfig;
      return '';
    },
    apply: async (_cluster, manifest) => { applied.push(manifest); },
    helm: async (_cluster, args) => {
      helm.push(args);
      if (args[0] === 'list') return JSON.stringify(releases);
      if (args[0] === 'get') return JSON.stringify(traefikValues);
      return '';
    },
    now: () => NOW,
    newId: () => 'rule-1',
  });
  monitoring = new MonitoringService(deps());
});

describe('the overview', () => {
  it('says an app waits for its machine while the machine is offline, and only then', async () => {
    const desk = { id: 'machine-desk', name: 'desk', status: 'stopped', machineId: 'desk', ownerId: 'me' } as ClusterMetadata;
    await db.infrastructure.saveCluster(desk);
    await db.infrastructure.saveDeploymentInfo(dep({ id: 'notes', name: 'Notes', namespace: 'notes', clusterId: desk.id, status: 'deploying' }));
    let online = false;
    monitoring = new MonitoringService({ ...deps(), machineStatus: (deviceId) => ({ online: deviceId === 'desk' && online }) });
    const offline = await monitoring.overview(ME);
    expect(offline.attention).toContainEqual({ subject: { kind: 'app', id: 'notes', name: 'Notes' }, state: 'warning', reasons: ['it waits for desk, which is offline: it deploys when the machine connects again'] });
    online = true;
    const connected = await monitoring.overview(ME);
    expect(connected.apps.find((row) => row.id === 'notes')).toMatchObject({ state: 'installing', reasons: ['it is being deployed'] });
  });

  it('shows a machine\'s cluster at rest as stopped, reads it for no alerts, and leaves it out of what needs attention', async () => {
    const resting = { id: 'machine-desk', name: 'desk', status: 'stopped', machineId: 'desk', ownerId: 'me' } as ClusterMetadata;
    await db.infrastructure.saveCluster(resting);
    const overview = await monitoring.overview(ME);
    expect(overview.clusters.find((row) => row.id === 'machine-desk')).toMatchObject({ state: 'stopped', reasons: ['its machine stops it while nothing runs on it'] });
    expect(overview.attention.some((entry) => entry.subject.id === 'machine-desk')).toBe(false);
    expect((await monitoring.allClusters()).map((cluster) => cluster.id)).not.toContain('machine-desk');
  });

  it('puts an app the health pass found unhealthy under what needs attention, with why, whatever its numbers say', async () => {
    await db.infrastructure.saveDeploymentInfo(dep({ id: 'gone', name: 'Gone', namespace: 'gone', status: 'unhealthy', healthReason: 'its namespace gone is not on its cluster, so nothing of it runs there; destroy the app or deploy it again' }));
    healthyApp(prom, { namespace: 'gone', services: ['web'] });

    const overview = await monitoring.overview(ME);

    expect(overview.attention).toEqual([{ subject: { kind: 'app', id: 'gone', name: 'Gone' }, state: 'down', reasons: ['its namespace gone is not on its cluster, so nothing of it runs there; destroy the app or deploy it again'] }]);
  });


  it('puts an app whose removal Kubernetes holds under what needs attention, with what it waits on', async () => {
    await db.infrastructure.saveDeploymentInfo(dep({ id: 'leaving', name: 'Leaving', namespace: 'leaving', status: 'destroying', healthReason: 'it is being removed, and Kubernetes is waiting on: example.com/hold' }));

    const overview = await monitoring.overview(ME);

    expect(overview.attention).toEqual([{ subject: { kind: 'app', id: 'leaving', name: 'Leaving' }, state: 'warning', reasons: ['it is being removed, and Kubernetes is waiting on: example.com/hold'] }]);
  });

  it('lists the person\'s apps worst first, with what needs attention', async () => {
    await db.infrastructure.saveDeploymentInfo(dep({ id: 'books', name: 'Books', namespace: 'books' }));
    await db.infrastructure.saveDeploymentInfo(dep({ id: 'shop', name: 'Shop', namespace: 'shop' }));
    await db.infrastructure.saveDeploymentInfo(dep({ id: 'theirs', name: 'Theirs', namespace: 'theirs', ownerId: 'someone' }));
    healthyApp(prom, { namespace: 'books', services: ['audiobookshelf'] });
    healthyApp(prom, { namespace: 'shop', services: ['web'] });
    prom.set(appQuery('up', { namespace: 'shop' }), 0);

    const overview = await monitoring.overview(ME);

    expect(overview.apps.map((app) => [app.name, app.state])).toEqual([['Shop', 'down'], ['Books', 'ok']]);
    expect(overview.attention).toEqual([{ subject: { kind: 'app', id: 'shop', name: 'Shop' }, state: 'down', reasons: ['it does not answer'] }]);
    expect(overview.apps[1]?.memoryShare).toBe(0.1);
  });

  it('shows a cluster without monitoring as getting it, and one that does not answer as unreachable', async () => {
    await db.infrastructure.saveCluster(remote);
    await db.infrastructure.saveDeploymentInfo(dep({ id: 'erp', name: 'ERP', namespace: 'erp' }));
    const bare = new MonitoringService({ ...deps(), prometheus: async () => { throw new Error('connection refused'); }, kubectl: async () => '' });
    const overview = await bare.overview(ME);
    expect(overview.clusters.find((row) => row.id === koalas.id)).toMatchObject({ state: 'installing', reasons: ['its monitoring is installed before its next app is deployed'] });
    expect(overview.apps[0]).toMatchObject({ name: 'ERP', state: 'installing' });
    expect(overview.clusters.find((row) => row.id === remote.id)).toMatchObject({ state: 'unreachable', reasons: [expect.stringContaining('the Prometheus its machine sends to does not answer')] });
  });

  it('shows the cluster this Koala runs in only to its owner', async () => {
    expect((await monitoring.overview(SOMEONE)).clusters).toEqual([]);
    expect((await monitoring.overview(ME)).clusters.map((row) => row.id)).toEqual([koalas.id]);
  });

  it('puts a firing alert among the app\'s reasons', async () => {
    await db.infrastructure.saveDeploymentInfo(dep({ id: 'books', name: 'Books', namespace: 'books' }));
    healthyApp(prom, { namespace: 'books', services: ['audiobookshelf'] });
    prom.firing = [{ labels: { alertname: 'KubePodCrashLooping', namespace: 'books' }, state: 'firing' }];
    const overview = await monitoring.overview(ME);
    expect(overview.apps[0]).toMatchObject({ state: 'warning', reasons: ['Books has a container that keeps restarting'] });
    expect(overview.firing).toHaveLength(1);
  });

  it('counts a cluster\'s machines and use', async () => {
    prom.set(clusterQuery('nodes'), 1).set(clusterQuery('diskShare'), 0.95);
    const row = (await monitoring.overview(ME)).clusters[0]!;
    expect(row).toMatchObject({ state: 'warning', reasons: ['the disk is 95% full'], numbers: { nodes: 1, nodesNotReady: 0, diskShare: 0.95 } });
  });
});

describe('an app\'s health', () => {
  it('charts it over the range, marks its releases and lists its alerts and rules', async () => {
    await db.infrastructure.saveDeploymentInfo(dep({ id: 'books', name: 'Books', namespace: 'books' }));
    healthyApp(prom, { namespace: 'books', services: ['audiobookshelf'] });
    prom.series.set(prom.scoped(appQuery('up', { namespace: 'books', services: ['audiobookshelf'] })!), [[1, 1], [2, 1]]);
    await db.releases.savePipelineRun({ id: 'run-1', projectId: 'p', deploymentId: 'books', commitSha: 'abcdef1234567', status: 'success', startedAt: '2026-10-17T10:00:00Z', promotedAt: '2026-10-17T11:00:00Z' } as never);
    await db.releases.savePipelineRun({ id: 'run-0', projectId: 'p', deploymentId: 'books', commitSha: 'old', status: 'success', startedAt: '2026-10-10T10:00:00Z', promotedAt: '2026-10-10T11:00:00Z' } as never);

    const view = await monitoring.appHealth(ME, 'books', '24h');

    expect(view.series).toEqual([{ chart: 'up', points: [[1, 1], [2, 1]] }]);
    expect(view.markers).toEqual([{ at: '2026-10-17T11:00:00Z', label: 'deployed abcdef12' }]);
    expect(view.lines[0]).toBe('Books is healthy.');
    expect(view.history).toMatchObject({ days: 10, kept: 10, applied: false, can: ['change'] });
  });

  it('is refused for someone else\'s app', async () => {
    await db.infrastructure.saveDeploymentInfo(dep({ id: 'books', name: 'Books', namespace: 'books' }));
    await expect(monitoring.appHealth(SOMEONE, 'books', '24h')).rejects.toMatchObject({ status: 404 });
  });
});

describe('history', () => {
  it('is set by whoever owns the cluster and applied with Helm at the chart\'s version', async () => {
    const history = await monitoring.setHistory(ME, koalas.id, 30);
    expect(helm[1]).toContain('prometheus.prometheusSpec.retention=30d');
    expect(helm[1]).toContain('79.1.0');
    expect(history.days).toBe(30);
    expect((await db.monitoring.getMonitoringSettings())[0]).toMatchObject({ clusterId: koalas.id, historyDays: 30, appliedAt: NOW.toISOString() });
  });

  it('refuses days out of range and people who do not own the cluster', async () => {
    await expect(monitoring.setHistory(ME, koalas.id, 0)).rejects.toMatchObject({ status: 400 });
    await expect(monitoring.setHistory(SOMEONE, koalas.id, 20)).rejects.toMatchObject({ status: 404 });
  });

  it('does nothing when Prometheus already keeps it on a volume', async () => {
    prometheusResource = { spec: { retention: '10d', retentionSize: '5GB', storage: { volumeClaimTemplate: {} } } };
    expect(await monitoring.applyHistory(koalas)).toBe(false);
    expect(helm).toEqual([]);
  });

  it('records why it could not be applied', async () => {
    monitoring = new MonitoringService({ ...deps(), helm: async () => { throw new Error('no route to the chart repository'); } });
    expect(await monitoring.applyHistory(koalas)).toBe(false);
    expect((await db.monitoring.getMonitoringSettings())[0]?.problem).toBe('no route to the chart repository');
  });
});

describe('alert rules', () => {
  beforeEach(async () => {
    await db.infrastructure.saveDeploymentInfo(dep({ id: 'books', name: 'Books', namespace: 'books' }));
    healthyApp(prom, { namespace: 'books', services: ['audiobookshelf'] });
  });

  it('becomes a PrometheusRule on the app\'s cluster and a record', async () => {
    const rule = await monitoring.addRule(ME, 'books', alertSpec('down') as AlertSpec, 'conv-1');
    expect(rule).toMatchObject({ id: 'rule-1', summary: 'Books has not answered for 5 minutes', conversationId: 'conv-1' });
    expect(at(JSON.parse(applied[0]!), 'spec', 'groups', 0, 'rules', 0, 'expr')).toBe('max(probe_success{namespace="books"}) < 1');
    expect(await db.monitoring.getAlertRules('me')).toHaveLength(1);
  });

  it('is removed from the cluster and the records', async () => {
    await monitoring.addRule(ME, 'books', alertSpec('down') as AlertSpec);
    await monitoring.removeRule(ME, 'rule-1');
    expect(kubectl.at(-1)).toEqual([koalas.id, 'delete', 'prometheusrule', 'koala-alert-rule-1', '-n', 'books', '--ignore-not-found']);
    expect(await db.monitoring.getAlertRules('me')).toEqual([]);
    await expect(monitoring.removeRule(SOMEONE, 'rule-1')).rejects.toMatchObject({ status: 404 });
  });

  it('says why one cannot be proposed', async () => {
    expect(await monitoring.proposeAlertProblem(ME, 'Nope', alertSpec('down') as AlertSpec)).toEqual({ error: 'no app called Nope; yours are: Books' });
    expect(await monitoring.proposeAlertProblem(ME, 'books', alertSpec('errors') as AlertSpec)).toMatchObject({ summary: containing('of its requests') });
  });
});

describe('counting each app\'s requests', () => {
  it('switches our Traefik\'s service labels on once', async () => {
    releases.push({ name: 'traefik', namespace: 'traefik', chart: 'traefik-41.4.0' });
    expect(await monitoring.applyRequestMetrics(koalas)).toBe('applied');
    expect(helm.at(-1)).toContain('metrics.prometheus.addServicesLabels=true');
    traefikValues = { metrics: { prometheus: { addServicesLabels: true } } };
    expect(await monitoring.applyRequestMetrics(koalas)).toBe('already');
  });

  it('configures k3s\'s Traefik, and leaves one the person configured alone', async () => {
    releases.push({ name: 'traefik', namespace: 'kube-system', chart: 'traefik-34.2.1' });
    expect(await monitoring.applyRequestMetrics(koalas)).toBe('applied');
    expect(JSON.parse(applied[0]!)).toMatchObject({ kind: 'HelmChartConfig', metadata: { name: 'traefik', namespace: 'kube-system' } });
    helmChartConfig = JSON.stringify({ metadata: { labels: {} }, spec: { valuesContent: 'ports: {}' } });
    expect(await monitoring.applyRequestMetrics(koalas)).toEqual({ problem: 'k3s\'s Traefik has settings of its own here, so request counting was not switched on' });
    expect(applied).toHaveLength(1);
  });
});

describe('Koala itself', () => {
  const reporting = () => {
    prom.answers.set(prom.scoped(koalaServicesQuery()), [{ metric: { service_name: 'koala-worker-engine' }, value: 1 }, { metric: { service_name: 'koala-backend' }, value: 1 }]);
    prom.set(koalaQuery('requestsPerSecond'), 1.5).set(koalaQuery('requestErrorShare'), 0).set(koalaQuery('requestSeconds'), 0.1)
      .set(koalaQuery('modelCallsPerMinute'), 2).set(koalaQuery('modelErrorShare'), 0).set(koalaQuery('modelSeconds'), 8).set(koalaQuery('modelQueued'), 0)
      .set(koalaQuery('workflowsStartedHour'), 4).set(koalaQuery('activityFailuresHour'), 0).set(koalaQuery('workFailuresDay'), 0).set(koalaQuery('reporting'), 2);
  };

  it('is read from the Prometheus of the cluster Koala runs in through the same named questions as an app, for anyone', async () => {
    reporting();
    const view = await monitoring.koala(SOMEONE);
    expect(view).toMatchObject({ state: 'ok', reasons: [], services: ['koala-backend', 'koala-worker-engine'], telemetry: { collector: true, tempo: true } });
    expect(view.numbers).toMatchObject({ requestsPerSecond: 1.5, modelCallsPerMinute: 2, workflowsStartedHour: 4 });
    expect(view.lines[0]).toBe('Koala is healthy.');
    expect(view.lines[1]).toBe('2 processes report: koala-backend, koala-worker-engine.');
    expect(prom.client.query).toHaveBeenCalledWith(inCluster(koalaQuery('modelQueued'), OWN_SERIES));
    expect((await monitoring.describeOverview(ME))).toContain('Koala itself: Koala is healthy. 2 processes report');
  });

  it('is down when nothing of Koala reports, and getting its monitoring while the collector or Tempo is missing', async () => {
    expect(await monitoring.koala(ME)).toMatchObject({ state: 'down', reasons: ['no part of Koala is reporting'], services: [] });
    telemetryInstalled = false;
    expect(await monitoring.koala(ME)).toMatchObject({ state: 'installing', telemetry: { collector: false, tempo: false }, numbers: {} });
  });

  it('takes its own alerts, set on "koala" by whoever runs it, as a PrometheusRule in the monitoring namespace', async () => {
    reporting();
    const spec = alertSpec('model_errors') as AlertSpec;
    expect(await monitoring.proposeAlertProblem(ME, 'koala', spec)).toEqual({ subject: { id: 'koala', name: 'Koala' }, summary: 'Tell me when over 20% of Koala\'s model calls fail for 10 minutes' });
    expect(await monitoring.proposeAlertProblem(SOMEONE, 'koala', spec)).toEqual({ error: 'only whoever runs this Koala can set alerts on Koala itself' });
    expect(await monitoring.proposeAlertProblem(ME, 'koala', alertSpec('down') as AlertSpec)).toEqual({ error: 'down is an alert about an app; on Koala itself the kinds are koala_down, model_errors and workflow_failures' });
    expect(await monitoring.proposeAlertProblem(ME, 'books', spec)).toEqual({ error: 'model_errors is an alert about Koala itself; name "koala", not an app' });

    const rule = await monitoring.addRule(ME, 'koala', spec, 'conv-1');
    expect(rule).toMatchObject({ deploymentId: 'koala', namespace: 'monitoring', appName: 'Koala', clusterId: koalas.id, conversationId: 'conv-1' });
    const manifest = JSON.parse(applied[0]!) as { metadata: { namespace: string }; spec: { groups: { rules: { expr: string }[] }[] } };
    expect(manifest.metadata.namespace).toBe('monitoring');
    expect(manifest.spec.groups[0]!.rules[0]!.expr).toBe(koalaAlertExpression(spec));
    await expect(monitoring.addRule(ME, 'books', spec)).rejects.toMatchObject({ status: 400 });

    prom.firing = [{ labels: { alertname: 'Koala_model_errors', [RULE_LABEL]: rule.id, namespace: 'monitoring' }, annotations: { summary: rule.summary }, state: 'firing' }];
    expect(await monitoring.koala(ME)).toMatchObject({ state: 'warning', reasons: [rule.summary] });
    expect((await monitoring.alerts(ME)).firing).toEqual([expect.objectContaining({ ruleId: rule.id, about: { kind: 'koala' } })]);

    await monitoring.removeRule(ME, rule.id);
    expect(kubectl.at(-1)).toEqual([koalas.id, 'delete', 'prometheusrule', `koala-alert-${rule.id}`, '-n', 'monitoring', '--ignore-not-found']);
  });
});

describe('which clusters are read', () => {
  it('reads the cluster Koala runs in and every healthy one, and not one stopped or offline', async () => {
    await db.infrastructure.saveCluster(remote);
    await db.infrastructure.saveCluster({ ...remote, id: 'c-stopped', name: 'stopped', status: 'stopped' });
    await db.infrastructure.saveCluster({ ...remote, id: 'c-off', name: 'off', status: 'offline' });
    expect((await monitoring.allClusters()).map((cluster) => cluster.id)).toEqual([koalas.id, remote.id]);
  });

  it('leaves out the cluster Koala runs in where it runs in none', async () => {
    monitoring = new MonitoringService({ ...deps(), ownCluster: async () => undefined, ownClusterId: () => undefined });
    await db.infrastructure.saveCluster(remote);
    expect((await monitoring.allClusters()).map((cluster) => cluster.id)).toEqual([remote.id]);
    expect((await monitoring.clustersOf(ME)).map((cluster) => cluster.id)).toEqual([remote.id]);
  });

  it('shows a person the cluster Koala runs in when it is theirs, and their own, offline ones too', async () => {
    await db.infrastructure.saveCluster(remote);
    await db.infrastructure.saveCluster({ ...remote, id: 'c-off', name: 'off', status: 'offline' });
    await db.infrastructure.saveCluster({ ...remote, id: 'c-theirs', name: 'theirs', ownerId: 'someone' });
    expect((await monitoring.clustersOf(ME)).map((cluster) => cluster.id)).toEqual([koalas.id, remote.id, 'c-off']);
    expect(monitoring.ownsCluster(ME, koalas)).toBe(true);
    expect(monitoring.ownsCluster(SOMEONE, koalas)).toBe(false);
  });

  it('shows root\'s own cluster, which nobody owns, to root\'s operators and to nobody else, on root alone', async () => {
    const root = { id: 'root', name: 'root', status: 'healthy' } as ClusterMetadata;
    monitoring = new MonitoringService({ ...deps(), ownCluster: async () => root, ownClusterId: () => root.id, rootAlerts: true });
    const operator = principalOf({ id: 'op', roles: ['operator'] }, { role: 'root' });
    expect((await monitoring.clustersOf(operator)).map((cluster) => cluster.id)).toEqual(['root']);
    expect(monitoring.ownsCluster(operator, root)).toBe(true);
    expect(await monitoring.clustersOf(principalOf({ id: 'someone' }, { role: 'root' }))).toEqual([]);
    expect(monitoring.ownsCluster(principalOf({ id: 'someone' }, { role: 'root' }), root)).toBe(false);
    const elsewhere = new MonitoringService({ ...deps(), ownCluster: async () => root, ownClusterId: () => root.id });
    expect(await elsewhere.clustersOf(operator)).toEqual([]);
  });

  it('tells the time from the clock when none is given', async () => {
    const before = Date.now();
    const withoutClock = deps();
    delete withoutClock.now;
    const view = await new MonitoringService(withoutClock).overview(ME);
    expect(Date.parse(view.checkedAt)).toBeGreaterThanOrEqual(before);
  });
});

describe('a machine\'s cluster, which sends to the Prometheus of the cluster Koala runs in', () => {
  const desk = { id: 'machine-desk', name: 'desk', status: 'healthy', machineId: 'desk', ownerId: 'me' } as ClusterMetadata;
  const onDesk = (query: string | undefined, value: number) => { if (query) prom.answers.set(inCluster(query, desk.id), [{ metric: {}, value }]); };

  beforeEach(async () => {
    await db.infrastructure.saveCluster(desk);
    await db.infrastructure.saveDeploymentInfo(dep({ id: 'books', name: 'Books', namespace: 'books', clusterId: desk.id }));
  });

  it('is read there, every question kept to its own series, and Koala\'s own cluster\'s to the series no machine sent', async () => {
    const subject = { namespace: 'books', services: [] };
    onDesk(appQuery('probed', subject), 1);
    onDesk(appQuery('up', subject), 1);
    onDesk(appQuery('podsRunning', subject), 1);
    onDesk(clusterQuery('nodes'), 1);
    prom.set(clusterQuery('nodes'), 3);
    const overview = await monitoring.overview(ME);
    expect(overview.apps.find((row) => row.id === 'books')).toMatchObject({ state: 'ok', numbers: { up: 1, podsRunning: 1 } });
    expect(overview.clusters.find((row) => row.id === desk.id)?.numbers.nodes).toBe(1);
    expect(overview.clusters.find((row) => row.id === koalas.id)?.numbers.nodes).toBe(3);
    expect(prom.client.query.mock.calls.every(([query]) => query.includes('koala_cluster=') || !/[a-z_]+\{|[a-z_]+\)/.test(query))).toBe(true);
    expect(kubectl.some((call) => call[0] === desk.id)).toBe(false);
  });

  it('hands each cluster only the alerts its own series raised', async () => {
    prom.firing = [
      { labels: { alertname: 'AppProbeDown', namespace: 'books', koala_cluster: desk.id }, state: 'firing' },
      { labels: { alertname: 'AppProbeDown', namespace: 'shop' }, state: 'firing' },
    ];
    const deskAlerts = await (await monitoring.reach(desk)).metrics!.alerts();
    const ownAlerts = await (await monitoring.reach(koalas)).metrics!.alerts();
    expect(deskAlerts.map((alert) => alert.labels.namespace)).toEqual(['books']);
    expect(ownAlerts.map((alert) => alert.labels.namespace)).toEqual(['shop']);
  });

  it('keeps an app\'s alert as a rule on the cluster Koala runs in, in monitoring, held to the machine\'s series and named for it', async () => {
    await monitoring.addRule(ME, 'books', alertSpec('down') as AlertSpec);
    const manifest = JSON.parse(applied[0]!) as Record<string, unknown>;
    expect(at(manifest, 'metadata', 'namespace')).toBe('monitoring');
    expect(at(manifest, 'spec', 'groups', 0, 'rules', 0, 'expr')).toBe('max(probe_success{koala_cluster="machine-desk",namespace="books"}) < 1');
    expect(at(manifest, 'spec', 'groups', 0, 'rules', 0, 'labels')).toMatchObject({ namespace: 'books', koala_cluster: desk.id });
    await monitoring.removeRule(ME, 'rule-1');
    expect(kubectl.at(-1)).toEqual([koalas.id, 'delete', 'prometheusrule', 'koala-alert-rule-1', '-n', 'monitoring', '--ignore-not-found']);
  });

  it('keeps the history of the cluster Koala runs in, which nobody changes from the machine', async () => {
    expect(await monitoring.historyOf(ME, desk)).toMatchObject({ days: 10, kept: 10, can: [] });
    await expect(monitoring.setHistory(ME, desk.id, 20)).rejects.toMatchObject({ status: 409 });
    expect(await monitoring.applyHistory(desk)).toBe(false);
  });
});

describe('the Prometheus of the cluster Koala runs in taking what machines send', () => {
  it('is switched on once, at the chart\'s version, and only on the cluster Koala runs in', async () => {
    expect(await monitoring.applyReceiver(koalas)).toBe(true);
    expect(helm.at(-1)).toEqual(['upgrade', 'kube-prometheus-stack', 'kube-prometheus-stack', '--repo', 'https://prometheus-community.github.io/helm-charts', '--version', '79.1.0', '-n', 'monitoring', '--reuse-values', '--set', 'prometheus.prometheusSpec.enableRemoteWriteReceiver=true']);
    prometheusResource = { spec: { retention: '10d', enableRemoteWriteReceiver: true } };
    const asked = helm.length;
    expect(await monitoring.applyReceiver(koalas)).toBe(false);
    expect(await monitoring.applyReceiver(remote)).toBe(false);
    expect(helm.length).toBe(asked);
  });
});

describe('Koala\'s own cluster when Koala runs on a machine', () => {
  const onOwn = (query: string | undefined, value: number) => prom.set(query, value);
  const own = { id: 'machine-home', name: 'home', status: 'healthy', machineId: 'home', ownerId: 'me' } as ClusterMetadata;

  it('keeps its own history and reads its own series, never sending itself to itself', async () => {
    monitoring = new MonitoringService({ ...deps(), ownCluster: async () => own, ownClusterId: () => own.id, prometheus: async () => prom.client });
    expect(await monitoring.historyOf(ME, own)).toMatchObject({ days: 10, kept: 10 });
    onOwn(clusterQuery('nodes'), 2);
    expect((await monitoring.clusterHealth(ME, own.id, '1h')).cluster.numbers.nodes).toBe(2);
  });
});

describe('root\'s own alerts', () => {
  it('are written as one PrometheusRule into root\'s own cluster, and nowhere else', async () => {
    await monitoring.applyOwnRules(koalas);
    expect(applied).toEqual([]);
    monitoring = new MonitoringService({ ...deps(), rootAlerts: true });
    await monitoring.applyOwnRules({ ...koalas, id: 'machine-other' } as ClusterMetadata);
    expect(applied).toEqual([]);
    await monitoring.applyOwnRules(koalas);
    const written = applied.map((manifest) => JSON.parse(manifest) as { kind: string; metadata: { name: string } });
    expect(written.map((manifest) => [manifest.kind, manifest.metadata.name])).toEqual([['PrometheusRule', 'koala-root-alerts']]);
  });
  it('on an instance are its workers\' rules, written into the cluster it runs in', async () => {
    monitoring = new MonitoringService({ ...deps(), instanceAlerts: true });
    await monitoring.applyOwnRules({ ...koalas, id: 'machine-other' } as ClusterMetadata);
    expect(applied).toEqual([]);
    await monitoring.applyOwnRules(koalas);
    const written = applied.map((manifest) => JSON.parse(manifest) as { kind: string; metadata: { name: string } });
    expect(written.map((manifest) => [manifest.kind, manifest.metadata.name])).toEqual([['PrometheusRule', 'koala-instance-alerts']]);
  });
});

describe('a machine pressed for room, and the pods evicted for it', () => {
  it('puts a machine pressed for disk under what needs attention, and never counts pods evicted for it as waiting', async () => {
    prom.set(clusterQuery('nodes'), 1);
    prom.answers.set(prom.scoped(clusterListQuery('pressure')), [
      { metric: { condition: 'DiskPressure' }, value: 1 },
      { metric: { condition: 'MemoryPressure' }, value: 0 },
      { metric: { condition: 'PIDPressure' }, value: 0 },
    ]);
    const overview = await monitoring.overview(ME);
    expect(overview.clusters[0]).toMatchObject({ numbers: { podsWaiting: 0, pressure: ['DiskPressure'] } });
    expect(overview.attention).toMatchObject([{ subject: { kind: 'cluster' }, reasons: ['the machine is low on disk; Kubernetes is evicting pods'] }]);
  });

  it('shows no pressure as unmeasured when the machine reports no conditions', async () => {
    prom.set(clusterQuery('nodes'), 1);
    expect((await monitoring.overview(ME)).clusters[0]!.numbers.pressure).toBeUndefined();
  });

  it('lists on the cluster\'s page the pods evicted in the last day, where, and why', async () => {
    prom.set(clusterQuery('nodes'), 1);
    prom.answers.set(prom.scoped(clusterListQuery('evictedDay')), [{ metric: { namespace: 'monitoring' }, value: 45 }, { metric: { namespace: 'infisical' }, value: 14 }]);
    prom.answers.set(prom.scoped(clusterListQuery('pressureDay')), [{ metric: { condition: 'DiskPressure' }, value: 1 }, { metric: { condition: 'PIDPressure' }, value: 0 }]);
    const page = await monitoring.clusterHealth(ME, koalas.id, '1h');
    expect(page.lines).toContain('59 pods were evicted in the last day, in monitoring (45) and infisical (14), because the machine was low on disk.');
  });
});

describe('a running app with a part that does not run', () => {
  it('needs attention, never as down, with why', async () => {
    const why = 'photo recognition is not running: recognition-a waits for room: 0/1 nodes are available: 1 Insufficient nvidia.com/gpu.';
    await db.infrastructure.saveDeploymentInfo(dep({ id: 'photos', name: 'Photos', namespace: 'photos', appType: 'immich', healthReason: why }));
    healthyApp(prom, { namespace: 'photos', services: ['immich'] });
    const { attention } = await monitoring.overview(ME);
    expect(attention).toEqual([{ subject: { kind: 'app', id: 'photos', name: 'Photos' }, state: 'warning', reasons: [why] }]);
  });
});

describe('an app Koala knows is unhealthy on a cluster that does not answer', () => {
  it('keeps what Koala knows of it beside its cluster not answering, never in place of it', async () => {
    await db.infrastructure.saveCluster(remote);
    await db.infrastructure.saveDeploymentInfo(dep({ id: 'shop', name: 'Shop', namespace: 'shop', clusterId: remote.id, status: 'unhealthy', healthReason: 'shop-0: CrashLoopBackOff' }));
    const unanswered = new MonitoringService({ ...deps(), prometheus: async () => { throw new Error('connection refused'); }, kubectl: async () => { throw new Error('connection refused'); } });

    const shop = (await unanswered.overview(ME)).apps.find((row) => row.id === 'shop');

    expect(shop?.state).toBe('down');
    expect(shop?.reasons[0]).toBe('shop-0: CrashLoopBackOff');
    expect(shop?.reasons.slice(1)).toEqual([expect.stringMatching(/^its cluster .*connection refused/)]);
  });
});

describe('an app\'s health told to an agent', () => {
  const episode = (id: string, summary: string, startedAt: string, resolvedAt?: string) =>
    ({ id, ownerId: 'me', clusterId: koalas.id, key: id, name: 'KubePodCrashLooping', summary, about: { kind: 'app', deploymentId: 'books' }, startedAt, ...(resolvedAt ? { resolvedAt } : {}) }) as const;

  beforeEach(async () => {
    const books = { namespace: 'books', services: ['audiobookshelf'] };
    healthyApp(prom, books);
    await db.infrastructure.saveDeploymentInfo(dep({ id: 'books', name: 'Books', namespace: books.namespace }));
  });

  it('says of a quiet app how it is, that no alert is set on it, and how much history there is, and nothing else', async () => {
    const said = (await monitoring.describeApp(ME, 'books')).split('\n');
    expect(said[0]).toBe('Books is healthy.');
    expect(said.slice(-2)).toEqual(['No alerts of the person\'s own are set on it.', 'Its cluster keeps 10 days of history.']);
    expect(said.join('\n')).not.toMatch(/Firing now|Recent alerts|Releases in the last day/);
  });

  it('says what is firing, the alerts that came and went, the ones the person set and the day\'s releases', async () => {
    prom.firing = [{ labels: { alertname: 'KubePodCrashLooping', namespace: 'books' }, state: 'firing' }];
    await db.monitoring.saveAlertEpisode(episode('over', 'Books was down', '2026-10-17T08:00:00Z', '2026-10-17T08:05:00Z'));
    await db.monitoring.saveAlertEpisode(episode('still', 'Books is slow', '2026-10-17T11:55:00Z'));
    await monitoring.addRule(ME, 'books', alertSpec('down') as AlertSpec);
    await db.releases.savePipelineRun({ id: 'run-1', projectId: 'p', deploymentId: 'books', commitSha: 'abcdef1234567', status: 'success', startedAt: '2026-10-17T10:00:00Z', promotedAt: '2026-10-17T11:00:00Z' } as never);

    const said = (await monitoring.describeApp(ME, 'books')).split('\n');

    expect(said).toContain('Firing now: Books has a container that keeps restarting.');
    expect(said).toContain('Recent alerts: Books was down (2026-10-17T08:00:00Z to 2026-10-17T08:05:00Z).');
    expect(said).toContain('Alerts set: Books has not answered for 5 minutes [rule-1].');
    expect(said).toContain('Releases in the last day: deployed abcdef12 at 2026-10-17T11:00:00Z.');
  });

  it('finds the app by its id before its name, the name however it is typed, and names the person\'s apps when there is none by it', async () => {
    await db.infrastructure.saveDeploymentInfo(dep({ id: 'films', name: 'books', namespace: 'films' }));
    await db.infrastructure.saveDeploymentInfo(dep({ id: 'theirs', name: 'Ledger', namespace: 'ledger', ownerId: 'someone' }));
    healthyApp(prom, { namespace: 'films', services: ['audiobookshelf'] });
    expect(await monitoring.describeApp(ME, 'films')).toMatch(/^books is healthy\./);
    expect(await monitoring.describeApp(ME, '  BOOKS ')).toMatch(/^books is /i);
    await expect(monitoring.describeApp(ME, 'Ledger')).rejects.toMatchObject({ status: 404, message: 'no app called Ledger; yours are: Books, books' });
    await expect(monitoring.describeApp(asPerson('nobody'), 'books')).rejects.toMatchObject({ status: 404, message: 'no app called books; yours are: none' });
  });
});
