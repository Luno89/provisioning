import { describe, expect, it } from 'vitest';
import { mock } from 'vitest-mock-extended';
import type { ClusterAccess, InfrastructureService, Reach } from '../infrastructure/index.js';
import { scriptedRollout, type Snapshot } from '@koala/provision/testing';
import { METRICS_CLIENT_SECRET } from '@koala/engine-core/root-client';
import { koalaClusterMonitoring, METRICS_SECRET_MISSING, MONITORING_CHARTS } from '../monitoring/lib/cluster-monitoring.js';
import { LOKI_STORE } from 'cdktf-infra/logging-values';
import { installClusterMonitoring } from './cluster-monitoring.js';

const PROBES = 'probes.monitoring.coreos.com\n';
const SENDING = { url: 'http://100.64.0.7:30320/api/machines/metrics', tokenUrl: 'https://koala.example/oidc/token', resource: 'urn:koala:instance:inst-1' };

const DESK: Reach = { clusterId: 'machine-desk', kind: 'machine', kubeconfig: 'apiVersion: v1' };
const OWN: Reach = { clusterId: 'machine-desk', kind: 'koala' };

function cluster(seen: { operator: boolean; blackbox: boolean; rollouts?: Snapshot[][]; charts?: Record<string, string>; telemetry?: boolean; namespaces?: string[]; metricsSecret?: false; lokiStore?: string; lokiSecret?: true }) {
  const access = mock<ClusterAccess>();
  const reached: Reach[] = [];
  access.kubectl.mockImplementation(async (target, args) => {
    reached.push(target as Reach);
    if (args[0] === 'api-resources') return seen.operator ? PROBES : '';
    if (args[0] === 'get' && args[1] === 'service') return (args[2] === 'blackbox-exporter' && seen.blackbox) || (seen.telemetry && (args[2] === 'otel-collector' || args[2] === 'tempo')) ? `service/${args[2]}` : '';
    if (args[0] === 'get' && args[1] === 'namespaces') return JSON.stringify({ items: (seen.namespaces ?? ['default', 'kube-system']).map((name) => ({ apiVersion: 'v1', kind: 'Namespace', metadata: { name } })) });
    if (args[0] === 'get' && args[1] === 'secret' && args[2] === LOKI_STORE.secret) return seen.lokiSecret ? `secret/${args[2]}` : '';
    if (args[0] === 'get' && args[1] === 'secret') return seen.metricsSecret === false ? '' : `secret/${args[2]}`;
    if (args[0] === 'get' && args[1] === 'statefulset' && args[2] === LOKI_STORE.statefulSet) return seen.lokiStore ?? '';
    return '';
  });
  access.apply.mockResolvedValue('');
  access.helm.mockImplementation(async (_target, args) => {
    if (args[0] === 'list') return JSON.stringify(Object.entries(seen.charts ?? {}).map(([name, chart]) => ({ name, chart })));
    if (args[0] === 'show' && args[1] === 'crds') return `# the CRDs of ${args[2]} ${args[args.indexOf('--version') + 1]}`;
    return '';
  });
  access.kubeconfigOf.mockImplementation(async (target) => `/clusters/kubeconfig-${(target as Reach).kind}`);
  const rollout = scriptedRollout(seen.rollouts ?? [[{ items: [] }]]);
  access.chartCluster.mockImplementation((target) => {
    reached.push(target as Reach);
    return { ...rollout, helm: async () => '' };
  });
  const terraform = mock<InfrastructureService>();
  terraform.deploy.mockResolvedValue(undefined as never);
  return { access, infra: terraform, reached, rollout };
}

describe('monitoring a machine\'s cluster', () => {
  it('installs the agent stack that sends to this Koala with a token its Prometheus takes from root, and makes or keeps no token of its own', async () => {
    const steps = cluster({ operator: false, blackbox: false });
    const { access, infra } = steps;
    await installClusterMonitoring(steps, { physicalName: 'machine-desk', reach: DESK, machine: SENDING });
    expect(access.apply).not.toHaveBeenCalled();
    expect(new Set(steps.reached)).toEqual(new Set([DESK]));
    expect(infra.deploy.mock.calls.map(([name]) => name)).toEqual(['machine-desk']);
    expect(infra.deploy.mock.calls[0]![1]).toMatchObject({
      env: {
        KUBECONFIG_PATH: '/clusters/kubeconfig-machine', CLUSTER_MONITORING: 'agent', INGRESS_SERVICE: 'NodePort',
        REMOTE_WRITE_URL: 'http://100.64.0.7:30320/api/machines/metrics', METRICS_TOKEN_URL: 'https://koala.example/oidc/token', METRICS_RESOURCE: 'urn:koala:instance:inst-1',
      },
    });
  });

  it('takes over the monitoring namespace the machine\'s agent made for its Secret, rather than making it again', async () => {
    const steps = cluster({ operator: false, blackbox: false, namespaces: ['default', 'kube-system', 'monitoring'] });
    await installClusterMonitoring(steps, { physicalName: 'machine-desk', reach: DESK, machine: SENDING });
    expect(JSON.parse(steps.infra.deploy.mock.calls[0]![1]!.env!.CLUSTER_EXISTING!)).toEqual(['v1/Namespace//monitoring']);
  });

  it('applies nothing while the Secret its Prometheus signs in to root with is not on the machine, saying why', async () => {
    const steps = cluster({ operator: false, blackbox: false, metricsSecret: false });
    await expect(installClusterMonitoring(steps, { physicalName: 'machine-desk', reach: DESK, machine: SENDING })).rejects.toThrow(METRICS_SECRET_MISSING('machine-desk'));
    expect(steps.access.kubectl).toHaveBeenCalledWith(DESK, ['get', 'secret', METRICS_CLIENT_SECRET.name, '-n', METRICS_CLIENT_SECRET.namespace, '--ignore-not-found', '-o', 'name']);
    expect(steps.infra.deploy).not.toHaveBeenCalled();
  });

  it('changes nothing on a machine whose collectors are already there', async () => {
    const steps = cluster({ operator: true, blackbox: true });
    await installClusterMonitoring(steps, { physicalName: 'machine-desk', reach: DESK, machine: SENDING });
    expect(steps.access.apply).not.toHaveBeenCalled();
    expect(steps.infra.deploy).not.toHaveBeenCalled();
  });

  it('gives any other cluster its whole stack, with no token', async () => {
    const steps = cluster({ operator: false, blackbox: false });
    await installClusterMonitoring(steps, { physicalName: 'shop-box', reach: DESK });
    expect(steps.access.apply.mock.calls.map(([, manifest]) => (JSON.parse(manifest) as { metadata: { name: string } }).metadata.name)).toEqual([LOKI_STORE.secret]);
    expect(steps.infra.deploy.mock.calls.map(([name]) => name)).toEqual(['shop-box', 'shop-box-observability']);
  });
});

describe('a cluster whose monitoring is at another version than Koala pins', () => {
  it('applies the operator\'s CRDs of the pinned stack server-side, then upgrades only the stack that is behind', async () => {
    const steps = cluster({ operator: true, blackbox: true, telemetry: true, lokiStore: LOKI_STORE.image, charts: { 'kube-prometheus-stack': 'kube-prometheus-stack-88.6.2', 'blackbox-exporter': `prometheus-blackbox-exporter-${MONITORING_CHARTS.blackbox.version}` } });
    const order: string[] = [];
    steps.access.apply.mockImplementation(async () => { order.push('crds'); return ''; });
    steps.infra.deploy.mockImplementation(async (name) => { order.push(`apply ${name}`); return undefined as never; });
    await installClusterMonitoring(steps, { physicalName: 'machine-desk', reach: OWN, pool: false, koala: true });
    expect(steps.access.helm).toHaveBeenCalledWith(OWN, ['show', 'crds', 'kube-prometheus-stack', '--repo', MONITORING_CHARTS.repo, '--version', MONITORING_CHARTS.stack.version]);
    expect(steps.access.apply).toHaveBeenCalledWith(OWN, `# the CRDs of kube-prometheus-stack ${MONITORING_CHARTS.stack.version}`, { serverSide: true });
    expect(order).toEqual(['crds', 'apply machine-desk']);
  });
});

describe('the sign-in of the object store Loki keeps its logs in', () => {
  const secretsApplied = (steps: ReturnType<typeof cluster>) => steps.access.apply.mock.calls
    .map(([, manifest]) => JSON.parse(manifest) as { kind: string; metadata: { name: string; namespace: string }; stringData: Record<string, string> })
    .filter((manifest) => manifest.kind === 'Secret');

  it('is made on the cluster, a fresh user and password of its own, before the observability stack that reads it is applied', async () => {
    const steps = cluster({ operator: false, blackbox: false });
    const order: string[] = [];
    steps.access.apply.mockImplementation(async (_target, manifest) => { order.push(`secret ${(JSON.parse(manifest) as { metadata: { name: string } }).metadata.name}`); return ''; });
    steps.infra.deploy.mockImplementation(async (name) => { order.push(`apply ${name}`); return undefined as never; });
    await installClusterMonitoring(steps, { physicalName: 'shop-box', reach: DESK });
    expect(order).toEqual(['apply shop-box', `secret ${LOKI_STORE.secret}`, 'apply shop-box-observability']);

    const other = cluster({ operator: false, blackbox: false });
    await installClusterMonitoring(other, { physicalName: 'shop-box-2', reach: DESK });
    const [made] = secretsApplied(steps);
    const [elsewhere] = secretsApplied(other);
    expect(made!.metadata).toEqual({ name: LOKI_STORE.secret, namespace: 'monitoring' });
    expect(Object.keys(made!.stringData).sort()).toEqual(['rootPassword', 'rootUser']);
    expect(made!.stringData.rootUser).toMatch(/^[0-9a-f]{16,}$/);
    expect(made!.stringData.rootPassword).toMatch(/^[0-9a-f]{40,}$/);
    expect(elsewhere!.stringData.rootUser).not.toBe(made!.stringData.rootUser);
    expect(elsewhere!.stringData.rootPassword).not.toBe(made!.stringData.rootPassword);
  });

  it('is kept as it is when the cluster already has it, so Loki\'s store keeps the sign-in its data was written under', async () => {
    const steps = cluster({ operator: true, blackbox: true, telemetry: true, lokiStore: 'docker.io/pgsty/minio:RELEASE.2026-03-14T12-00-00Z', lokiSecret: true });
    await installClusterMonitoring(steps, { physicalName: 'shop-box', reach: DESK });
    expect(secretsApplied(steps)).toEqual([]);
    expect(steps.infra.deploy.mock.calls.map(([name]) => name)).toEqual(['shop-box-observability']);
  });

  it('brings a cluster whose Loki store still runs another build up to the pinned one, and leaves one already on it alone', async () => {
    const behind = cluster({ operator: true, blackbox: true, telemetry: true, lokiStore: 'docker.io/pgsty/minio:RELEASE.2026-03-14T12-00-00Z' });
    await installClusterMonitoring(behind, koalaClusterMonitoring(false, OWN));
    expect(behind.access.kubectl).toHaveBeenCalledWith(OWN, ['get', 'statefulset', LOKI_STORE.statefulSet, '-n', 'monitoring', '--ignore-not-found', '-o', 'jsonpath={.spec.template.spec.containers[0].image}']);
    expect(secretsApplied(behind).map((manifest) => manifest.metadata.name)).toEqual([LOKI_STORE.secret]);
    expect(behind.infra.deploy.mock.calls.map(([name]) => name)).toEqual(['machine-desk-observability']);

    const current = cluster({ operator: true, blackbox: true, telemetry: true, lokiStore: LOKI_STORE.image, lokiSecret: true });
    await installClusterMonitoring(current, koalaClusterMonitoring(false, OWN));
    expect(current.infra.deploy).not.toHaveBeenCalled();
  });
});

describe('monitoring Koala\'s own cluster', () => {
  const fromDeploy = { physicalName: 'machine-desk', reach: OWN, pool: false, koala: true };

  it('keeps that name, the cluster\'s id, when only a deploy asks, so the stacks the worker applied stay the only ones', async () => {
    const steps = cluster({ operator: false, blackbox: false });
    await installClusterMonitoring(steps, fromDeploy);
    expect(steps.infra.deploy.mock.calls.map(([name]) => name)).toEqual(['machine-desk', 'machine-desk-observability']);
  });
});

describe('monitoring a cluster that cannot be reached', () => {
  it('installs nothing and fails with why the cluster could not be reached', async () => {
    const steps = cluster({ operator: false, blackbox: false });
    steps.access.kubectl.mockRejectedValue(new Error('machine-desk is stopped until something runs on it'));
    await expect(installClusterMonitoring(steps, { physicalName: 'stopped-desk', reach: DESK })).rejects.toThrow('stopped until something runs on it');
    expect(steps.infra.deploy).not.toHaveBeenCalled();
  });
});

describe('waiting for the monitoring to run', () => {
  const exporter = (available: number) => ({ kind: 'Deployment', metadata: { name: 'blackbox-exporter', namespace: 'monitoring', generation: 1, annotations: { 'deployment.kubernetes.io/revision': '1' } }, spec: { replicas: 1 }, status: { observedGeneration: 1, replicas: 1, updatedReplicas: 1, availableReplicas: available } });
  const set = { kind: 'ReplicaSet', metadata: { name: 'blackbox-exporter-1', namespace: 'monitoring', annotations: { 'deployment.kubernetes.io/revision': '1' }, ownerReferences: [{ kind: 'Deployment', name: 'blackbox-exporter' }] } };
  const pod = (state: Record<string, unknown>) => ({ kind: 'Pod', metadata: { name: 'blackbox-exporter-1-a', namespace: 'monitoring', ownerReferences: [{ kind: 'ReplicaSet', name: 'blackbox-exporter-1' }] }, status: { phase: 'Running', containerStatuses: [{ name: 'c', ...state }] } });
  const starting = { items: [exporter(0), set, pod({ ready: false, state: { waiting: { reason: 'ContainerCreating' } } })] };
  const running = { items: [exporter(1), set, pod({ ready: true, state: { running: {} } })] };

  it('watches the namespaces each part installs into once Terraform is done, and ends when everything there has rolled out', async () => {
    const steps = cluster({ operator: false, blackbox: false, rollouts: [[starting], [starting, running]] });
    const told: string[] = [];
    await installClusterMonitoring(steps, { physicalName: 'shop-box', reach: DESK }, { report: (line) => told.push(line) });
    const watched = steps.rollout.listed.map((path) => path.split('/namespaces/')[1]?.split('/')[0]);
    expect(new Set(watched)).toEqual(new Set(['monitoring', 'traefik']));
    expect(told).toContain('the monitoring of shop-box waits: deployment/blackbox-exporter has 0 of 1 available\nblackbox-exporter-1-a waits in ContainerCreating');
    expect(steps.infra.deploy.mock.calls.map(([name]) => name)).toEqual(['shop-box', 'shop-box-observability']);
  });

  it('tells whoever follows it what it installs and each line the watch says while it waits', async () => {
    const steps = cluster({ operator: false, blackbox: false, rollouts: [[starting], [starting, running]] });
    const told: string[] = [];
    await installClusterMonitoring(steps, koalaClusterMonitoring(false, OWN), { report: (line) => told.push(line) });
    expect(told[0]).toBe('machine-desk has no monitoring yet; installing cluster and observability');
    expect(told.filter((line) => line.startsWith('the monitoring of machine-desk waits: '))).toHaveLength(1);
  });

  it('fails the install, saying why, once something it made can never run', async () => {
    const steps = cluster({ operator: false, blackbox: false, rollouts: [[{ items: [exporter(0), set, pod({ ready: false, state: { waiting: { reason: 'ImagePullBackOff' } } })] }]] });
    await expect(installClusterMonitoring(steps, { physicalName: 'shop-box', reach: DESK }))
      .rejects.toThrow('the monitoring of shop-box cannot finish: blackbox-exporter-1-a: ImagePullBackOff');
    expect(steps.infra.deploy.mock.calls.map(([name]) => name)).toEqual(['shop-box']);
  });
});
