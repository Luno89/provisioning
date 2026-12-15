import { mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { mock, type MockProxy } from 'vitest-mock-extended';
import { MockActivityEnvironment } from '@temporalio/testing';
import { ClusterCommandFailed, KUBE_TOOLS } from '@koala/provision';
import { scriptedRollout } from '@koala/provision/testing';
import { ClusterUnreachable, type ClusterAccess, type InfisicalService, type InfrastructureService, type Reach } from '../infrastructure/index.js';
import type { GiteaService } from '../projects/index.js';
import { ODOO_PROJECT_APP } from '../releases/index.js';
import type { Followed } from '../platform/index.js';
import { CheckWorkloadActivity } from './CheckWorkloadActivity.js';
import { DestroyAppActivity } from './DestroyAppActivity.js';
import { ResizeDiskActivity } from './ResizeDiskActivity.js';
import { SyncConfigActivity } from './SyncConfigActivity.js';
import { PushOpenWebUiSettingsActivity } from './PushOpenWebUiSettingsActivity.js';
import { failureOf } from '@koala/engine-core/failures';
import { VerifyGpuRuntimeActivity } from './VerifyGpuRuntimeActivity.js';
import { handedReach } from './handed-reach.js';
import { clusterActivities, type ClusterSetup } from '../worker-cluster.js';

const gitea = vi.hoisted(() => ({
  getRegistryHosts: vi.fn(),
  getRawFile: vi.fn(),
  createDeployToken: vi.fn(),
  revokeToken: vi.fn(),
}));

import { RunPipelineActivity } from './RunPipelineActivity.js';

const DESK: Reach = { clusterId: 'machine-desk', kind: 'machine', kubeconfig: 'apiVersion: v1\nkind: Config\n' };
const KOALA: Reach = { clusterId: 'machine-dev1', kind: 'koala' };
const LOG = join(mkdtempSync(join(tmpdir(), 'cluster-steps-')), 'step.log');

let access: MockProxy<ClusterAccess>;
let infra: MockProxy<InfrastructureService>;
let said: Array<{ reach: Reach; args: readonly string[] }>;

const steps = () => ({ access, infra, gitea: gitea as unknown as GiteaService, infisical: mock<InfisicalService>(), database: { mongo: { uri: 'mongodb://unused', dbName: 'unused' }, dataKey: 'cluster-steps-test-key' }, machineMetricsUrl: { off: 'these tests deploy to no other machine' } });

beforeEach(() => {
  access = mock<ClusterAccess>();
  Object.defineProperty(access, 'here', { value: { root: false, koalaMachineId: 'koala' }, configurable: true });
  infra = mock<InfrastructureService>();
  said = [];
  access.kubeconfigOf.mockImplementation(async (target) => `/clusters/kubeconfig-${(target as Reach).kind}`);
  access.kubectl.mockImplementation(async (target, args) => {
    said.push({ reach: target as Reach, args });
    if (args.includes('deployments,statefulsets,daemonsets,replicasets,jobs,pods,events')) return JSON.stringify({ items: [{ kind: 'Deployment', metadata: { name: 'open-webui', generation: 1 }, spec: { replicas: 0 }, status: { observedGeneration: 1 } }] });
    return args.includes('services,endpointslices.discovery.k8s.io') ? JSON.stringify({ items: [] }) : '';
  });
  access.helm.mockResolvedValue('');
  access.chartCluster.mockImplementation(() => ({ ...scriptedRollout([[{ items: [] }]]), helm: async () => '' }));
  access.apply.mockResolvedValue('');
  infra.deploy.mockResolvedValue({ stdout: '', logFile: LOG });
  infra.destroy.mockResolvedValue({ stdout: '', logFile: LOG });
});

describe('the reach a cluster step works with', () => {
  it('is the one its workflow handed it', () => {
    expect(handedReach({ clusterId: 'machine-desk', reach: DESK })).toBe(DESK);
  });

  it('is the machine whose kubeconfig a step scheduled before this release carries', () => {
    expect(handedReach({ clusterId: 'machine-desk', kubeconfig: 'apiVersion: v1' })).toEqual({ clusterId: 'machine-desk', kind: 'machine', kubeconfig: 'apiVersion: v1' });
  });

  it('is refused, never guessed, when nothing was handed', () => {
    expect(() => handedReach({ clusterId: 'machine-desk' })).toThrow('this step was handed no way to reach machine-desk');
  });
});

describe('checking a workload', () => {
  const listed = (items: unknown[]) => JSON.stringify({ items });
  const shop = { kind: 'Deployment', metadata: { name: 'shop', generation: 2, annotations: { 'deployment.kubernetes.io/revision': '2' } }, spec: { replicas: 1, template: { metadata: { labels: { app: 'shop' } } } }, status: { observedGeneration: 2, replicas: 1, updatedReplicas: 1, availableReplicas: 1 } };
  const set = (name: string, revision: string, extra: Record<string, unknown> = {}) => ({ kind: 'ReplicaSet', metadata: { name, annotations: { 'deployment.kubernetes.io/revision': revision }, ownerReferences: [{ kind: 'Deployment', name: 'shop' }] }, ...extra });
  const pod = (name: string, owner: string, ready: boolean) => ({ kind: 'Pod', metadata: { name, labels: { app: 'shop' }, ownerReferences: [{ kind: 'ReplicaSet', name: owner }] }, status: { phase: 'Running', containerStatuses: [{ ready, restartCount: 0, state: { running: {} } }] } });
  const service = (name: string, selector?: Record<string, string>) => ({ kind: 'Service', metadata: { name }, spec: { type: 'ClusterIP', ...(selector ? { selector } : {}) } });
  const checked = async (workloads: unknown[], services: unknown[]) => {
    access.kubectl.mockResolvedValueOnce(listed(workloads));
    access.kubectl.mockResolvedValueOnce(listed(services));
    return CheckWorkloadActivity({ name: 'shop', clusterId: 'machine-desk', reach: DESK }, { access });
  };
  const slice = (serviceName: string, ready: boolean | undefined) => ({ kind: 'EndpointSlice', metadata: { name: `${serviceName}-x1`, labels: { 'kubernetes.io/service-name': serviceName } }, endpoints: [{ addresses: ['10.42.0.9'], conditions: ready === undefined ? {} : { ready } }] });

  it('reads the workloads of the app\'s namespace on the cluster it was handed, and is healthy once they have rolled out and each of its services has a ready endpoint', async () => {
    access.kubectl.mockResolvedValueOnce(listed([shop, set('shop-2', '2'), pod('shop-2-a', 'shop-2', true)]));
    access.kubectl.mockResolvedValueOnce(listed([service('shop', { app: 'shop' }), slice('shop', true), service('outside'), service('metrics', { app: 'shop' }), slice('metrics', undefined)]));
    const read = await CheckWorkloadActivity({ name: 'shop', namespace: 'shop-1a2b3c', clusterId: 'machine-desk', reach: DESK }, { access });
    expect(read.health).toBe('healthy');
    expect(access.kubectl).toHaveBeenCalledWith(DESK, ['get', 'deployments,statefulsets,daemonsets,replicasets,jobs,pods,events', '-n', 'shop-1a2b3c', '-o', 'json']);
    expect(access.kubectl).toHaveBeenCalledWith(DESK, ['get', 'services,endpointslices.discovery.k8s.io', '-n', 'shop-1a2b3c', '-o', 'json']);
  });

  it('is still starting while a service of the app, rolled out, has no ready endpoint yet', async () => {
    const read = await checked([shop, set('shop-2', '2'), pod('shop-2-a', 'shop-2', true)], [service('shop', { app: 'shop' }), slice('shop', false)]);
    expect(read).toEqual({ health: 'starting', reason: 'service/shop has no ready endpoint yet', tries: {} });
  });

  it('is unhealthy, with why, when a service of the app selects none of its pods, so nothing can ever serve it', async () => {
    const read = await checked([shop, set('shop-2', '2'), pod('shop-2-a', 'shop-2', true)], [service('shop', { app: 'shop-web' })]);
    expect(read).toEqual({ health: 'unhealthy', reason: 'service/shop selects none of the app\'s workloads (app=shop-web), so nothing can serve it' });
  });

  it('judges a service by the pod template of the workload it selects, waiting while that workload\'s pod has not started yet', async () => {
    const templated = { ...shop, spec: { replicas: 1, template: { metadata: { labels: { app: 'shop' } } } } };
    const read = await checked([templated, set('shop-2', '2')], [service('shop', { app: 'shop' })]);
    expect(read).toEqual({ health: 'starting', reason: 'service/shop has no ready endpoint yet', tries: {} });
  });

  it('passes over the service of a release slot scaled to nothing, which serves nothing on purpose', async () => {
    const live = { ...shop, spec: { replicas: 1, template: { metadata: { labels: { app: 'shop', slot: 'a' } } } } };
    const idle = { kind: 'Deployment', metadata: { name: 'shop-b', generation: 1 }, spec: { replicas: 0, template: { metadata: { labels: { app: 'shop', slot: 'b' } } } }, status: { observedGeneration: 1 } };
    const read = await checked([live, idle, set('shop-2', '2'), pod('shop-2-a', 'shop-2', true)], [service('shop-a', { app: 'shop', slot: 'a' }), slice('shop-a', true), service('shop-b', { app: 'shop', slot: 'b' })]);
    expect(read.health).toBe('healthy');
  });

  it('is still starting while the deployment has not seen its new spec, though the old pods are ready', async () => {
    access.kubectl.mockResolvedValueOnce(listed([{ ...shop, metadata: { ...shop.metadata, generation: 3 } }, set('shop-2', '2'), pod('shop-2-a', 'shop-2', true)]));
    const read = await CheckWorkloadActivity({ name: 'shop', clusterId: 'machine-desk', reach: DESK }, { access });
    expect(read).toEqual({ health: 'starting', reason: 'deployment/shop has not seen its new spec', tries: {} });
  });

  it('gives a crashing app three tries, carried from one check to the next, before it is unhealthy', async () => {
    const crashing = (restartCount: number) => ({ kind: 'Pod', metadata: { name: 'shop-2-a', ownerReferences: [{ kind: 'ReplicaSet', name: 'shop-2' }] }, status: { phase: 'Running', containerStatuses: [{ ready: false, restartCount, state: { waiting: { reason: 'CrashLoopBackOff' } }, lastState: { terminated: { exitCode: 1, finishedAt: '2026-12-05T12:00:00Z' } } }] } });
    const down = { ...shop, status: { ...shop.status, availableReplicas: 0 } };
    const check = async (restartCount: number, tries?: Awaited<ReturnType<typeof CheckWorkloadActivity>>['tries']) => {
      access.kubectl.mockResolvedValueOnce(listed([down, set('shop-2', '2'), crashing(restartCount)]));
      return CheckWorkloadActivity({ name: 'shop', clusterId: 'machine-desk', reach: DESK, tries }, { access });
    };
    const first = await check(4);
    expect(first).toMatchObject({ health: 'starting', reason: 'deployment/shop has 0 of 1 available; shop-2-a crashed 1 of 3 tries\nshop-2-a waits in CrashLoopBackOff; it last ended with exit code 1' });
    const second = await check(5, first.tries);
    expect(second.health).toBe('starting');
    expect(await check(6, second.tries)).toEqual({ health: 'unhealthy', reason: 'shop-2-a: CrashLoopBackOff, on 3 tries\nshop-2-a last ended with exit code 1' });
  });

  it('says under what the app waits on why its pod is not available, with its newest warnings and the end of the log it wrote before it last ended, each line in the deploy log', async () => {
    const log = join(mkdtempSync(join(tmpdir(), 'why-')), 'deploy.log');
    const down = { ...shop, status: { ...shop.status, availableReplicas: 0 } };
    const crashed = { kind: 'Pod', metadata: { name: 'shop-2-a', namespace: 'shop-1a2b3c', ownerReferences: [{ kind: 'ReplicaSet', name: 'shop-2' }] }, status: { phase: 'Running', containerStatuses: [{ name: 'odoo', ready: false, restartCount: 1, state: { waiting: { reason: 'CrashLoopBackOff', message: 'back-off 10s restarting failed container=odoo' } }, lastState: { terminated: { exitCode: 1, reason: 'Error', finishedAt: '2026-12-05T12:00:00Z' } } }] } };
    const warned = { kind: 'Event', metadata: { name: 'shop-2-a.1', namespace: 'shop-1a2b3c' }, type: 'Warning', reason: 'BackOff', message: 'Back-off restarting failed container odoo', involvedObject: { kind: 'Pod', name: 'shop-2-a' }, lastTimestamp: '2026-12-05T12:00:01Z' };
    access.kubectl.mockImplementation(async (_target, args) => (args[0] === 'logs' ? 'psycopg2.OperationalError: could not connect to server\n' : listed([down, set('shop-2', '2'), crashed, warned])));
    const read = await CheckWorkloadActivity({ name: 'shop', namespace: 'shop-1a2b3c', clusterId: 'machine-desk', reach: DESK, logFile: log }, { access });
    const why = [
      'deployment/shop has 0 of 1 available; shop-2-a crashed 1 of 3 tries',
      'shop-2-a waits in CrashLoopBackOff: back-off 10s restarting failed container=odoo; it last ended with exit code 1 (Error)',
      'the end of its log before it last ended:',
      'psycopg2.OperationalError: could not connect to server',
      'shop-2-a was warned: BackOff: Back-off restarting failed container odoo',
    ];
    expect(read).toMatchObject({ health: 'starting', reason: why.join('\n') });
    expect(access.kubectl).toHaveBeenCalledWith(DESK, ['logs', 'shop-2-a', '-n', 'shop-1a2b3c', '-c', 'odoo', '--previous', '--tail', '20']);
    expect(readFileSync(log, 'utf8')).toBe(`[deploy] waiting: ${why[0]}\n${why.slice(1).map((line) => `[deploy] ${line}\n`).join('')}`);
  });

  it('writes what the app waits on to its deploy log when it changes, and not again while it stays the same', async () => {
    const log = join(mkdtempSync(join(tmpdir(), 'waiting-')), 'deploy.log');
    const unseen = listed([{ ...shop, metadata: { ...shop.metadata, generation: 3 } }, set('shop-2', '2'), pod('shop-2-a', 'shop-2', true)]);
    access.kubectl.mockResolvedValue(unseen);
    const first = await CheckWorkloadActivity({ name: 'shop', clusterId: 'machine-desk', reach: DESK, logFile: log }, { access });
    await CheckWorkloadActivity({ name: 'shop', clusterId: 'machine-desk', reach: DESK, logFile: log, told: first.reason }, { access });
    expect(readFileSync(log, 'utf8')).toBe('[deploy] waiting: deployment/shop has not seen its new spec\n');
  });

  describe('a model server\'s start', () => {
    const server = { kind: 'Deployment', metadata: { name: 'chat-vllm', generation: 1, annotations: { 'deployment.kubernetes.io/revision': '1' } }, spec: { replicas: 1 }, status: { observedGeneration: 1, replicas: 1, updatedReplicas: 1, availableReplicas: 0 } };
    const serverSet = { kind: 'ReplicaSet', metadata: { name: 'chat-vllm-1', annotations: { 'deployment.kubernetes.io/revision': '1' }, ownerReferences: [{ kind: 'Deployment', name: 'chat-vllm' }] } };
    const serverPod = (container: Record<string, unknown>) => ({ kind: 'Pod', metadata: { name: 'chat-vllm-1-a', namespace: 'chat', ownerReferences: [{ kind: 'ReplicaSet', name: 'chat-vllm-1' }] }, status: { phase: 'Running', containerStatuses: [{ name: 'vllm', ready: false, ...container }] } });
    const refused = { kind: 'Event', metadata: { name: 'chat-vllm-1-a.1', namespace: 'chat' }, type: 'Warning', reason: 'Unhealthy', message: 'Readiness probe failed: Get "http://10.42.0.5:8000/health": dial tcp 10.42.0.5:8000: connect: connection refused', involvedObject: { kind: 'Pod', name: 'chat-vllm-1-a' }, lastTimestamp: '2026-12-15T17:44:01Z' };
    const LOADING = [
      'INFO 12-15 17:43:10 [gpu_model_runner.py:1876] Starting to load model /root/.cache/huggingface/amd-qwen3-8-27b-quark-awq-mxfp4...',
      'INFO 12-15 17:44:01 [default_loader.py:262] Loading weights took 48.21 seconds',
      'INFO 12-15 17:44:02 [gpu_model_runner.py:1901] Model loading took 17.9 GiB and 50.3 seconds',
      'INFO 12-15 17:44:20 [backends.py:530] Using cache directory: /root/.cache/vllm/torch_compile_cache/1a2b for vLLM\'s torch.compile',
    ].join('\n');
    const OUT_OF_MEMORY = [
      LOADING,
      'INFO 12-15 17:45:20 [monitor.py:34] torch.compile takes 58.03 s in total',
      '  File "/usr/local/lib/python3.12/dist-packages/vllm/v1/worker/gpu_worker.py", line 263, in determine_available_memory',
      '  File "/usr/local/lib/python3.12/dist-packages/vllm/v1/worker/gpu_model_runner.py", line 3301, in profile_cudagraph_memory',
      'torch.OutOfMemoryError: HIP out of memory. Tried to allocate 1.17 GiB. GPU 0 has a total capacity of 31.86 GiB of which 158.00 MiB is free. Of the allocated memory 30.64 GiB is allocated by PyTorch',
    ].join('\n');
    const start = { name: 'chat', namespace: 'chat', clusterId: 'machine-desk', reach: DESK, appType: 'vllm', deploymentRecordId: 'record-1' };
    let told: Array<{ id: string; startup: unknown }>;
    const startups = { tell: async (id: string, startup: unknown) => { told.push({ id, startup }); } };
    const serverSays = (items: unknown[], log: string) => access.kubectl.mockImplementation(async (_target, args) => (args[0] === 'logs' ? `${log}\n` : listed(items)));

    beforeEach(() => { told = []; });

    it('shows the phase the server\'s own log says it is in, and no probe it refuses while it loads as a warning', async () => {
      serverSays([server, serverSet, serverPod({ restartCount: 0, state: { running: { startedAt: '2026-12-15T17:43:00Z' } } }), refused], LOADING);
      const read = await CheckWorkloadActivity(start, { access, startups });
      expect(told).toEqual([{ id: 'record-1', startup: { phase: 'compiling' } }]);
      expect(read.health).toBe('starting');
      expect(read.reason).toContain('the model server is compiling');
      expect(read.reason).not.toContain('probe failed');
    });

    it('stops the deploy, saying in plain words what failed and the server\'s own error, once it crashed the same way in the same phase twice', async () => {
      const crashed = (restartCount: number) => serverPod({ restartCount, state: { waiting: { reason: 'CrashLoopBackOff' } }, lastState: { terminated: { exitCode: 1, reason: 'Error', finishedAt: '2026-12-15T17:45:30Z' } } });
      serverSays([server, serverSet, crashed(1)], OUT_OF_MEMORY);
      const first = await CheckWorkloadActivity(start, { access, startups });
      expect(first.health).toBe('starting');
      serverSays([server, serverSet, crashed(1)], OUT_OF_MEMORY);
      const again = await CheckWorkloadActivity({ ...start, tries: first.tries, crashes: first.crashes }, { access, startups });
      expect(again.health).toBe('starting');
      serverSays([server, serverSet, crashed(2)], OUT_OF_MEMORY);
      const second = await CheckWorkloadActivity({ ...start, tries: again.tries, crashes: again.crashes }, { access, startups });
      expect(second.health).toBe('unhealthy');
      expect(second.reason.split('\n').slice(0, 2)).toEqual([
        'the model server ran out of GPU memory while warming up, the same way twice, so it will not start as it is set up',
        'torch.OutOfMemoryError: HIP out of memory. Tried to allocate 1.17 GiB. GPU 0 has a total capacity of 31.86 GiB of which 158.00 MiB is free. Of the allocated memory 30.64 GiB is allocated by PyTorch',
      ]);
      expect(second.reason).toContain('Koala stopped it so it no longer holds the GPU: change its settings and deploy it again');
      expect(second.serverStopped).toBe(true);
      expect(access.kubectl).toHaveBeenCalledWith(DESK, ['scale', 'deployment/chat-vllm', '--replicas=0', '-n', 'chat']);
      expect(access.kubectl.mock.calls.filter(([, args]) => args[0] === 'scale')).toHaveLength(1);
    });
  });

  it('says when the cluster refuses to make the pods', async () => {
    access.kubectl.mockResolvedValueOnce(listed([{ ...shop, status: { observedGeneration: 2 } }, set('shop-2', '2', { status: { conditions: [{ type: 'ReplicaFailure', status: 'True', reason: 'FailedCreate', message: 'exceeded quota: koala' }] } })]));
    const read = await CheckWorkloadActivity({ name: 'shop', clusterId: 'machine-desk', reach: DESK }, { access });
    expect(read.health).toBe('unhealthy');
    expect(read.reason).toContain('exceeded quota');
  });

  it('keeps waiting while the cluster does not answer yet, writing why to the deploy log once', async () => {
    const log = join(mkdtempSync(join(tmpdir(), 'unanswered-')), 'deploy.log');
    const refused = { code: 1, stdout: '', stderr: 'The connection to the server 100.64.0.7:6443 was refused - did you specify the right host or port?' };
    access.kubectl.mockRejectedValue(new ClusterCommandFailed('machine-desk', { command: KUBE_TOOLS.kubectl, args: ['get'] }, refused));
    const first = await CheckWorkloadActivity({ name: 'shop', clusterId: 'machine-desk', reach: DESK, logFile: log }, { access });
    expect(first.health).toBe('unknown');
    expect(first.reason).toMatch(/^the workload cannot be read yet: .*was refused/);
    await CheckWorkloadActivity({ name: 'shop', clusterId: 'machine-desk', reach: DESK, logFile: log, told: first.reason }, { access });
    expect(readFileSync(log, 'utf8')).toBe(`[deploy] waiting: ${first.reason}\n`);
  });

  it('ends unhealthy, with why, when the workload can never be read', async () => {
    access.kubectl.mockRejectedValueOnce(new ClusterUnreachable('machine-desk', 'stopped', 'desk is stopped until something runs on it'));
    expect(await CheckWorkloadActivity({ name: 'shop', clusterId: 'machine-desk', reach: DESK }, { access })).toEqual({ health: 'unhealthy', reason: 'the workload could not be read: desk is stopped until something runs on it' });
    access.kubectl.mockResolvedValueOnce('<html>not a list</html>');
    const garbled = await CheckWorkloadActivity({ name: 'shop', clusterId: 'machine-desk', reach: DESK }, { access });
    expect(garbled.health).toBe('unhealthy');
    expect(garbled.reason).toMatch(/^the workload could not be read: .*JSON/);
  });

  it('fails at once when it was handed no way to reach the cluster', async () => {
    await expect(CheckWorkloadActivity({ name: 'shop', clusterId: 'machine-desk' }, { access })).rejects.toThrow('handed no way to reach machine-desk');
    expect(access.kubectl).not.toHaveBeenCalled();
  });
});

describe('readying a machine\'s GPUs', () => {
  const node = (gpus: number) => ({ kind: 'Node', metadata: { name: 'desk' }, status: { allocatable: { cpu: '16', 'nvidia.com/gpu': String(gpus) } } });
  const plugin = (generation: number, seen: number, updated: number) => ({ kind: 'DaemonSet', metadata: { name: 'nvidia-device-plugin-daemonset', namespace: 'kube-system', generation }, status: { observedGeneration: seen, desiredNumberScheduled: 1, updatedNumberScheduled: updated, numberAvailable: updated } });
  const pluginPod = (status: Record<string, unknown>) => ({ kind: 'Pod', metadata: { name: 'nvidia-device-plugin-daemonset-x', namespace: 'kube-system', ownerReferences: [{ kind: 'DaemonSet', name: 'nvidia-device-plugin-daemonset' }] }, status });
  const running = pluginPod({ phase: 'Running', containerStatuses: [{ ready: true, restartCount: 0, state: { running: {} } }] });
  const crashing = (restarts: number) => pluginPod({ phase: 'Running', containerStatuses: [{ ready: false, restartCount: restarts, state: { waiting: { reason: 'CrashLoopBackOff', message: 'back-off restarting failed container' } } }] });
  const machine = (...rounds: object[][]) => {
    const cluster = scriptedRollout([rounds.map((items) => ({ items }))]);
    access.chartCluster.mockImplementation((target) => {
      said.push({ reach: target as Reach, args: ['watch'] });
      return { ...cluster, helm: async () => '' };
    });
    return cluster;
  };
  const logFile = () => join(mkdtempSync(join(tmpdir(), 'koala-gpus-')), 'deploy.log');

  it('is not ready while the plugin it applied has not rolled out, even though the plugin from before still advertises the GPUs', async () => {
    machine([node(2), plugin(2, 1, 0), running], [node(2), plugin(2, 2, 1), running]);
    const log = logFile();
    await VerifyGpuRuntimeActivity({ clusterId: 'machine-desk', reach: DESK, vendor: 'nvidia', resource: 'nvidia.com/gpu', count:2, machine: 'desk', logFile: log }, { access });
    expect(readFileSync(log, 'utf8').split('\n').filter(Boolean)).toEqual([
      '[gpus] the NVIDIA device plugin is not running its new spec yet: daemonset/nvidia-device-plugin-daemonset has not seen its new spec',
      '[gpus] desk advertises 2 NVIDIA GPUs to the scheduler, as nvidia.com/gpu',
    ]);
  });

  it('fails with what to do when k3s there has no NVIDIA runtime for the plugin', async () => {
    machine([node(0), plugin(1, 1, 0), pluginPod({ phase: 'Pending' })], [node(0), plugin(1, 1, 0), pluginPod({ phase: 'Pending' }), { kind: 'Event', metadata: { name: 'x.1', namespace: 'kube-system' }, reason: 'FailedCreatePodSandBox', message: 'failed to get sandbox runtime: no runtime for "nvidia" is configured' }]);
    await expect(VerifyGpuRuntimeActivity({ clusterId: 'machine-desk', reach: DESK, vendor: 'nvidia', resource: 'nvidia.com/gpu', count:1, machine: 'desk' }, { access }))
      .rejects.toThrow(/^the NVIDIA device plugin cannot run on desk: failed to get sandbox runtime: no runtime for "nvidia" is configured\. Run the command from My Machines again on it, .*restart k3s there once it is installed, then deploy again\.$/);
  });

  it('applies the vendor\'s device plugin on the cluster it was handed and is ready once the node advertises what the app asks', async () => {
    const applied: string[] = [];
    access.apply.mockImplementation(async (target, manifest) => { said.push({ reach: target as Reach, args: ['apply'] }); applied.push(manifest); return ''; });
    machine([node(0), plugin(1, 1, 1), running], [node(1), plugin(1, 1, 1), running], [node(2), plugin(1, 1, 1), running]);
    const log = logFile();
    await VerifyGpuRuntimeActivity({ clusterId: 'machine-desk', reach: DESK, vendor: 'nvidia', resource: 'nvidia.com/gpu', count:2, machine: 'desk', logFile: log }, { access });
    expect(readFileSync(log, 'utf8')).toContain('[gpus] desk advertises 2 NVIDIA GPUs to the scheduler, as nvidia.com/gpu');
    expect(applied[0]).toContain('nvidia-device-plugin-daemonset');
    expect(said.map((call) => call.args[0])).toEqual(['apply', 'watch']);
    expect(said.every((call) => call.reach === DESK)).toBe(true);
  });

  it('fails with what to do once the plugin\'s pod has crashed on three tries, and watches only the nodes, the plugin, its pods and their events', async () => {
    const cluster = machine([node(0), plugin(1, 1, 0), crashing(6)], [node(0), plugin(1, 1, 0), crashing(7)], [node(0), plugin(1, 1, 0), crashing(8)], [node(0), plugin(1, 1, 0), crashing(9)]);
    await expect(VerifyGpuRuntimeActivity({ clusterId: 'machine-desk', reach: DESK, vendor: 'nvidia', resource: 'nvidia.com/gpu', count:1, machine: 'desk' }, { access }))
      .rejects.toThrow(/^the NVIDIA device plugin cannot run on desk: .*CrashLoopBackOff.*on 3 tries.*\. What Koala could read of it is below\.\nnvidia-device-plugin-daemonset-x waits in CrashLoopBackOff: back-off restarting failed container$/);
    expect(cluster.listed.sort()).toEqual([
      '/api/v1/namespaces/kube-system/events?fieldSelector=involvedObject.kind%3DPod',
      '/api/v1/namespaces/kube-system/pods?labelSelector=name%3Dnvidia-device-plugin-ds',
      '/api/v1/nodes?',
      '/apis/apps/v1/namespaces/kube-system/daemonsets?fieldSelector=metadata.name%3Dnvidia-device-plugin-daemonset',
    ]);
  });

  describe('saying why the plugin\'s pod is not available', () => {
    const POD = 'amdgpu-device-plugin-daemonset-zvxlw';
    const amdNode = (product: number) => ({ kind: 'Node', metadata: { name: 'desk' }, status: { allocatable: { 'amd.com/gpu-ai-pro-r9700': String(product) } } });
    const amdPlugin = (available: number) => ({ kind: 'DaemonSet', metadata: { name: 'amdgpu-device-plugin-daemonset', namespace: 'kube-system', generation: 1 }, status: { observedGeneration: 1, desiredNumberScheduled: 1, updatedNumberScheduled: 1, numberAvailable: available } });
    const amdPod = (ready: boolean, container: Record<string, unknown>) => ({ kind: 'Pod', metadata: { name: POD, namespace: 'kube-system', ownerReferences: [{ kind: 'DaemonSet', name: 'amdgpu-device-plugin-daemonset' }] }, status: { phase: 'Running', conditions: [{ type: 'Ready', status: ready ? 'True' : 'False' }], containerStatuses: [{ name: 'amdgpu-dp-cntr', image: 'docker.io/rocm/k8s-device-plugin:1.31.0.6', ready, ...container }] } });
    const amdRunning = amdPod(true, { restartCount: 2, state: { running: {} } });
    const backOff = (restarts: number) => ({ restartCount: restarts, state: { waiting: { reason: 'CrashLoopBackOff', message: `back-off ${10 * restarts}s restarting failed container=amdgpu-dp-cntr pod=${POD}_kube-system(1)` } } });
    const ended = (terminated: Record<string, unknown>) => ({ lastState: { terminated: { finishedAt: '2026-12-14T10:00:00Z', ...terminated } } });
    const warned = (id: string, reason: string, message: string, at: string, about = POD) => ({ kind: 'Event', metadata: { name: `${about}.${id}`, namespace: 'kube-system', creationTimestamp: at }, type: 'Warning', reason, message, involvedObject: { kind: 'Pod', name: about }, lastTimestamp: at });
    const normal = { kind: 'Event', metadata: { name: `${POD}.pulled`, namespace: 'kube-system' }, type: 'Normal', reason: 'Pulled', message: 'Container image already present on machine', involvedObject: { kind: 'Pod', name: POD }, lastTimestamp: '2026-12-14T10:00:05Z' };
    const NO_KFD = 'failed to create containerd task: failed to create shim task: OCI runtime create failed: error mounting "/dev/kfd": no such file or directory';
    const lines = (log: string) => readFileSync(log, 'utf8').split('\n').filter(Boolean);
    const withLogs = (rounds: object[][], logs: (args: readonly string[]) => Promise<string>) => {
      const cluster = scriptedRollout([rounds.map((items) => ({ items }))]);
      const read: string[][] = [];
      access.chartCluster.mockImplementation(() => ({ ...cluster, helm: async () => '', kubectl: async (args) => (args[0] === 'logs' ? (read.push([...args]), logs(args)) : cluster.kubectl(args)) }));
      return read;
    };

    it('names the container\'s waiting reason, how it last ended and the pod\'s newest warnings, once each, and reads no log of a container that never started', async () => {
      const read = withLogs([
        [amdNode(0), amdPlugin(0), amdPod(false, { ...backOff(1), ...ended({ exitCode: 128, reason: 'StartError', message: NO_KFD }) }),
          warned('a', 'Failed', `Error: ${NO_KFD}`, '2026-12-14T10:00:01Z'),
          warned('b', 'BackOff', `Back-off restarting failed container amdgpu-dp-cntr in pod ${POD}_kube-system(1)`, '2026-12-14T10:00:03Z'),
          warned('c', 'BackOff', `Back-off restarting failed container amdgpu-dp-cntr in pod ${POD}_kube-system(1)`, '2026-12-14T10:00:02Z'),
          warned('d', 'FailedMount', 'MountVolume.SetUp failed for volume "kfd" : hostPath type check failed: /dev/kfd is not a character device', '2026-12-14T09:59:00Z'),
          warned('e', 'BackOff', 'Back-off restarting failed container other', '2026-12-14T10:00:04Z', 'another-pod'),
          normal],
        [amdNode(0), amdPlugin(0), amdRunning],
        [amdNode(1), amdPlugin(1), amdRunning],
      ], async () => 'never asked');
      const log = logFile();
      await VerifyGpuRuntimeActivity({ clusterId: 'machine-desk', reach: DESK, vendor: 'amd', resource: 'amd.com/gpu-ai-pro-r9700', count: 1, machine: 'desk', logFile: log }, { access });
      expect(lines(log)).toEqual([
        `[gpus] the AMD device plugin is not running its new spec yet: daemonset/amdgpu-device-plugin-daemonset has 0 of 1 available; ${POD} crashed 1 of 3 tries`,
        `[gpus] ${POD} waits in CrashLoopBackOff: back-off 10s restarting failed container=amdgpu-dp-cntr pod=${POD}_kube-system(1); it last ended with exit code 128 (StartError): ${NO_KFD}`,
        `[gpus] ${POD} was warned: BackOff: Back-off restarting failed container amdgpu-dp-cntr in pod ${POD}_kube-system(1); FailedMount: MountVolume.SetUp failed for volume "kfd" : hostPath type check failed: /dev/kfd is not a character device`,
        '[gpus] the AMD device plugin is not running its new spec yet: daemonset/amdgpu-device-plugin-daemonset has 0 of 1 available',
        '[gpus] desk advertises 1 AMD GPU to the scheduler, as amd.com/gpu-ai-pro-r9700',
      ]);
      expect(read).toEqual([]);
    });

    it('says the plugin itself crashed, with its log, when it panics at start as it did on the owner\'s machine, never blaming the driver', async () => {
      const crashed = (restarts: number) => amdPod(false, { ...backOff(restarts), ...ended({ exitCode: 2, reason: 'Error' }) });
      withLogs([[amdNode(0), amdPlugin(0), crashed(1)], [amdNode(0), amdPlugin(0), crashed(3)]], async () => [
        'panic: runtime error: invalid memory address or nil pointer dereference',
        '[signal SIGSEGV: segmentation violation code=0x1 addr=0x0 pc=0x5b6d2e]',
        'goroutine 1 [running]:',
        'github.com/fsnotify/fsnotify.(*Watcher).Close(0x0)',
        '\t/go/pkg/mod/github.com/fsnotify/fsnotify@v1.4.9/inotify.go:94 +0x2e',
      ].join('\n'));
      const failed = await VerifyGpuRuntimeActivity({ clusterId: 'machine-desk', reach: DESK, vendor: 'amd', resource: 'amd.com/gpu-ai-pro-r9700', count: 1, machine: 'desk' }, { access }).then(() => undefined, (err: unknown) => err);
      const told = (failed as Error).message.split('\n');
      expect(told[0]).toBe(`the AMD device plugin cannot run on desk: ${POD}: CrashLoopBackOff, on 3 tries. The AMD device plugin itself crashed: its log, below, ends in a Go panic, a fault of the plugin and not of the driver. The panic names inotify: desk may have used up its inotify instances, and raising fs.inotify.max_user_instances there (sysctl) then deploying again may let it start.`);
      expect(told.slice(2)).toEqual(['the end of its log before it last ended:', 'panic: runtime error: invalid memory address or nil pointer dereference', '[signal SIGSEGV: segmentation violation code=0x1 addr=0x0 pc=0x5b6d2e]', 'goroutine 1 [running]:', 'github.com/fsnotify/fsnotify.(*Watcher).Close(0x0)', '\t/go/pkg/mod/github.com/fsnotify/fsnotify@v1.4.9/inotify.go:94 +0x2e']);
    });

    it('shows the end of the log a crashed container wrote before it last ended, and fails with it on the third try', async () => {
      const crashed = (restarts: number) => amdPod(false, { ...backOff(restarts), ...ended({ exitCode: 1, reason: 'Error' }) });
      const read = withLogs([
        [amdNode(0), amdPlugin(0), crashed(1)],
        [amdNode(0), amdPlugin(0), crashed(1), warned('b', 'BackOff', 'Back-off restarting failed container', '2026-12-14T10:00:03Z')],
        [amdNode(0), amdPlugin(0), crashed(2), warned('b', 'BackOff', 'Back-off restarting failed container', '2026-12-14T10:00:03Z')],
        [amdNode(0), amdPlugin(0), crashed(3), warned('b', 'BackOff', 'Back-off restarting failed container', '2026-12-14T10:00:03Z')],
      ], async () => 'I1214 starting the AMD GPU device plugin\nF1214 no AMD GPU found: /sys/class/kfd/kfd/topology/nodes is empty\n');
      const log = logFile();
      const failed = await VerifyGpuRuntimeActivity({ clusterId: 'machine-desk', reach: DESK, vendor: 'amd', resource: 'amd.com/gpu-ai-pro-r9700', count: 1, machine: 'desk', logFile: log }, { access }).then(() => undefined, (err: unknown) => err);
      expect((failed as Error).message).toBe([
        `the AMD device plugin cannot run on desk: ${POD}: CrashLoopBackOff, on 3 tries. Restart k3s on it once the AMD kernel driver is loaded.`,
        `${POD} waits in CrashLoopBackOff: back-off 30s restarting failed container=amdgpu-dp-cntr pod=${POD}_kube-system(1); it last ended with exit code 1 (Error)`,
        'the end of its log before it last ended:',
        'I1214 starting the AMD GPU device plugin',
        'F1214 no AMD GPU found: /sys/class/kfd/kfd/topology/nodes is empty',
        `${POD} was warned: BackOff: Back-off restarting failed container`,
      ].join('\n'));
      expect(read.at(-1)).toEqual(['logs', POD, '-n', 'kube-system', '-c', 'amdgpu-dp-cntr', '--previous', '--tail', '20']);
      expect(lines(log)).toContain('[gpus] the end of its log before it last ended:');
      expect(lines(log)).toContain('[gpus] F1214 no AMD GPU found: /sys/class/kfd/kfd/topology/nodes is empty');
    });

    it('says the log a crashed container wrote could not be read, and why, rather than leave it out', async () => {
      withLogs([
        [amdNode(0), amdPlugin(0), amdPod(false, { ...backOff(1), ...ended({ exitCode: 2, reason: 'Error', message: 'plugin exited' }) })],
        [amdNode(1), amdPlugin(1), amdRunning],
      ], async () => { throw new Error('unable to retrieve container logs for containerd://4f2a'); });
      const log = logFile();
      await VerifyGpuRuntimeActivity({ clusterId: 'machine-desk', reach: DESK, vendor: 'amd', resource: 'amd.com/gpu-ai-pro-r9700', count: 1, machine: 'desk', logFile: log }, { access });
      expect(lines(log).slice(1, 3)).toEqual([
        `[gpus] ${POD} waits in CrashLoopBackOff: back-off 10s restarting failed container=amdgpu-dp-cntr pod=${POD}_kube-system(1); it last ended with exit code 2 (Error): plugin exited`,
        '[gpus] its log before it last ended could not be read: unable to retrieve container logs for containerd://4f2a',
      ]);
    });

    it('fails at once when the plugin\'s image cannot be pulled, with the warning that says why', async () => {
      withLogs([
        [amdNode(0), amdPlugin(0), amdPod(false, { restartCount: 0, state: { waiting: { reason: 'ImagePullBackOff', message: 'Back-off pulling image "docker.io/rocm/k8s-device-plugin:1.31.0.6"' } } }),
          warned('a', 'Failed', 'Failed to pull image "docker.io/rocm/k8s-device-plugin:1.31.0.6": rpc error: code = NotFound desc = failed to pull and unpack image "docker.io/rocm/k8s-device-plugin:1.31.0.6": not found', '2026-12-14T10:00:01Z'),
          warned('b', 'Failed', 'Error: ImagePullBackOff', '2026-12-14T10:00:02Z')],
      ], async () => 'never asked');
      const failed = await VerifyGpuRuntimeActivity({ clusterId: 'machine-desk', reach: DESK, vendor: 'amd', resource: 'amd.com/gpu-ai-pro-r9700', count: 1, machine: 'desk' }, { access }).then(() => undefined, (err: unknown) => err);
      expect((failed as Error).message).toBe([
        `the AMD device plugin cannot run on desk: ${POD}: ImagePullBackOff, its image docker.io/rocm/k8s-device-plugin:1.31.0.6 could not be pulled: Back-off pulling image "docker.io/rocm/k8s-device-plugin:1.31.0.6". Koala could not pull the plugin's pinned image docker.io/rocm/k8s-device-plugin:1.31.0.6 from docker.io: check that desk reaches docker.io, then deploy again.`,
        `${POD} was warned: Failed: Error: ImagePullBackOff; Failed: Failed to pull image "docker.io/rocm/k8s-device-plugin:1.31.0.6": rpc error: code = NotFound desc = failed to pull and unpack image "docker.io/rocm/k8s-device-plugin:1.31.0.6": not found`,
      ].join('\n'));
    });
  });

  it('fails, saying why, when the cluster refuses to show the GPUs\' state', async () => {
    access.chartCluster.mockReturnValue({ helm: async () => '', kubectl: async () => { throw new Error('Error from server (Forbidden): nodes is forbidden'); }, watch: async () => { throw new Error('a refused list opens no watch'); } });
    await expect(VerifyGpuRuntimeActivity({ clusterId: 'machine-desk', reach: DESK, vendor: 'nvidia', resource: 'nvidia.com/gpu', count:1, machine: 'desk' }, { access }))
      .rejects.toThrow('the NVIDIA GPUs of desk could not be watched: Error from server (Forbidden): nodes is forbidden');
  });

  it('on AMD applies the plugin naming each product\'s own resource and counts only the resource the deploy asked for, never the integrated GPU\'s', async () => {
    const applied: string[] = [];
    access.apply.mockImplementation(async (target, manifest) => { said.push({ reach: target as Reach, args: ['apply'] }); applied.push(manifest); return ''; });
    const amdNode = (product: number) => ({ kind: 'Node', metadata: { name: 'desk' }, status: { allocatable: { cpu: '32', 'amd.com/gpu': '1', ...(product ? { 'amd.com/gpu-ai-pro-r9700': String(product) } : {}) } } });
    const amdPlugin = { kind: 'DaemonSet', metadata: { name: 'amdgpu-device-plugin-daemonset', namespace: 'kube-system', generation: 1 }, status: { observedGeneration: 1, desiredNumberScheduled: 1, updatedNumberScheduled: 1, numberAvailable: 1 } };
    const amdPod = { kind: 'Pod', metadata: { name: 'amdgpu-device-plugin-daemonset-x', namespace: 'kube-system', ownerReferences: [{ kind: 'DaemonSet', name: 'amdgpu-device-plugin-daemonset' }] }, status: { phase: 'Running', containerStatuses: [{ ready: true, restartCount: 0, state: { running: {} } }] } };
    machine([amdNode(0), amdPlugin, amdPod], [amdNode(1), amdPlugin, amdPod]);
    const log = logFile();
    await VerifyGpuRuntimeActivity({ clusterId: 'machine-desk', reach: DESK, vendor: 'amd', resource: 'amd.com/gpu-ai-pro-r9700', count: 1, machine: 'desk', logFile: log }, { access });
    expect(applied[0]).toContain('--resource_naming_strategy=product');
    expect(readFileSync(log, 'utf8').split('\n').filter(Boolean)).toEqual([
      '[gpus] the node advertises 0 of the 1 AMD GPU asked for so far, as amd.com/gpu-ai-pro-r9700',
      '[gpus] desk advertises 1 AMD GPU to the scheduler, as amd.com/gpu-ai-pro-r9700',
    ]);
  });

  it('refuses a deploy that did not say which resource its GPUs are offered under, touching nothing', async () => {
    await expect(VerifyGpuRuntimeActivity({ clusterId: 'machine-desk', reach: DESK, vendor: 'amd', count: 1 }, { access })).rejects.toThrow('the deploy did not say which resource its GPUs are offered to pods under: deploy it again, and Koala takes it from what the machine reports');
    expect(access.apply).not.toHaveBeenCalled();
  });

  it('refuses a deploy that did not say how many GPUs it uses, touching nothing', async () => {
    await expect(VerifyGpuRuntimeActivity({ clusterId: 'machine-desk', reach: DESK, vendor: 'nvidia' }, { access })).rejects.toThrow('the deploy did not say how many GPUs it uses: deploy it again, saying 1 or more. Koala runs no model on CPU.');
    expect(access.apply).not.toHaveBeenCalled();
  });
});

describe('removing an app', () => {
  const base = { name: 'shop', clusterId: 'machine-desk', clusterName: 'desk', strategy: 'native', logFile: LOG, deploymentId: 'd1', namespace: 'shop-1a2b3c', reach: DESK };

  it('destroys its stack with the kubeconfig of the cluster it was handed, then waits for its namespace to go', async () => {
    await DestroyAppActivity(base, steps());
    expect(infra.destroy).toHaveBeenCalledWith('app-desk-d1', { logFile: LOG, env: expect.objectContaining({ APP_STACK_PURPOSE: 'destroy', KUBECONFIG: '/clusters/kubeconfig-machine', CLUSTER_NAME: 'desk', DEPLOYMENT_NAME: 'shop-1a2b3c', APP_SERVICE_TYPE: 'NodePort' }) as unknown });
    expect(infra.destroy.mock.calls[0]![1]?.env).not.toHaveProperty('KUBECONFIG_CONTEXT');
    expect(infra.destroy.mock.calls[0]![1]?.env).not.toHaveProperty('SELF_MANAGED_K8S');
    expect(said.map((call) => [call.reach, call.args.slice(0, 3)])).toEqual([
      [DESK, ['delete', 'namespace', 'shop-1a2b3c']],
      [DESK, ['wait', '--for=delete', 'namespace/shop-1a2b3c']],
    ]);
  });

  it('uninstalls an Odoo release with helm and removes its namespace, with no stack', async () => {
    await DestroyAppActivity({ ...base, appType: ODOO_PROJECT_APP }, steps());
    expect(access.helm).toHaveBeenCalledWith(DESK, ['uninstall', 'shop-1a2b3c', '-n', 'shop-1a2b3c', '--ignore-not-found']);
    expect(infra.destroy).not.toHaveBeenCalled();
    expect(said.map((call) => call.args[0])).toEqual(['delete', 'wait']);
  });

  it('never touches a platform namespace', async () => {
    await expect(DestroyAppActivity({ ...base, namespace: 'kube-system' }, steps())).rejects.toThrow();
    expect(access.kubectl).not.toHaveBeenCalled();
    expect(infra.destroy).not.toHaveBeenCalled();
  });

  it('is refused, touching nothing, when it was handed no stack id', async () => {
    const { deploymentId: _id, ...unnamed } = base;
    await expect(DestroyAppActivity(unnamed as typeof base, steps())).rejects.toThrow('handed no stack id');
    expect(infra.destroy).not.toHaveBeenCalled();
    expect(access.kubectl).not.toHaveBeenCalled();
  });

  it('fails with the cluster\'s reason when it cannot be reached, and removes nothing', async () => {
    access.kubeconfigOf.mockRejectedValue(new ClusterUnreachable('machine-dev1', 'no-account', 'this process is not running inside Koala\'s cluster, so it has no account there to reach it with'));
    await expect(DestroyAppActivity({ ...base, reach: KOALA }, steps())).rejects.toThrow('no account there to reach it with');
    expect(infra.destroy).not.toHaveBeenCalled();
  });
});

describe('resizing an app\'s disk', () => {
  it('applies its stack again with the new sizes, through the kubeconfig of the cluster it was handed', async () => {
    await ResizeDiskActivity({ name: 'shop', clusterId: 'machine-dev1', reach: KOALA, clusterName: 'koala', strategy: 'native', appType: 'wordpress', storage: { db: '20Gi' }, logFile: LOG, deploymentId: 'd1' }, steps());
    expect(access.kubeconfigOf).toHaveBeenCalledWith(KOALA);
    expect(infra.deploy).toHaveBeenCalledWith('app-koala-d1', { logFile: LOG, env: expect.objectContaining({ KUBECONFIG: '/clusters/kubeconfig-koala', APP_TYPE: 'wordpress', APP_SERVICE_TYPE: 'NodePort' }) as unknown, signal: expect.any(AbortSignal) as unknown });
    expect(infra.deploy.mock.calls[0]![1]?.env).not.toHaveProperty('KUBECONFIG_CONTEXT');
  });

  it('is refused when it was handed no way to reach the cluster', async () => {
    await expect(ResizeDiskActivity({ name: 'shop', clusterId: 'c', clusterName: 'c', strategy: 'native', appType: 'wordpress', storage: {}, logFile: LOG, deploymentId: 'd1' }, steps())).rejects.toThrow('handed no way to reach c');
    expect(infra.deploy).not.toHaveBeenCalled();
  });
});

describe('an app handed no stack id', () => {
  it('is neither resized nor synced, so no other app\'s state is applied over', async () => {
    const unnamed = { name: 'shop', clusterId: 'machine-dev1', reach: KOALA, clusterName: 'koala', strategy: 'native', appType: 'wordpress', logFile: LOG };
    await expect(ResizeDiskActivity({ ...unnamed, storage: { db: '20Gi' } } as never, steps())).rejects.toThrow('handed no stack id');
    await expect(SyncConfigActivity(unnamed as never, steps())).rejects.toThrow('handed no stack id');
    expect(infra.deploy).not.toHaveBeenCalled();
  });
});

describe('syncing an app\'s settings', () => {
  it('applies its stack and restarts its deployments on the cluster it was handed, and leaves Open WebUI\'s search settings to their own step', async () => {
    access.kubectl.mockImplementation(async (target, args) => {
      said.push({ reach: target as Reach, args });
      return 'OK';
    });
    const synced = await SyncConfigActivity({ name: 'chat', namespace: 'chat-1', clusterId: 'machine-desk', reach: DESK, clusterName: 'desk', strategy: 'native', appType: 'openwebui', logFile: LOG, deploymentId: 'd2', webuiEnableWebSearch: true }, steps());
    expect(synced).toMatchObject({ status: 'synced', namespace: 'chat-1' });
    expect(infra.deploy.mock.calls[0]![1]?.env).toMatchObject({ KUBECONFIG: '/clusters/kubeconfig-machine', APP_SERVICE_TYPE: 'NodePort' });
    expect(said.every((call) => call.reach === DESK)).toBe(true);
    expect(said.map((call) => call.args.slice(0, 3).join(' '))).toEqual(['rollout restart deployment']);
  });
});

describe('pushing Open WebUI\'s search settings, a step of its own', () => {
  const PODS = JSON.stringify({ items: [{ metadata: { name: 'open-webui-new', creationTimestamp: '2026-12-09T10:00:00Z' }, status: { conditions: [{ type: 'Ready', status: 'True' }] } }] });
  const webuiAt = (observed: number) => ({ items: [{ kind: 'Deployment', metadata: { name: 'open-webui', namespace: 'chat-1', generation: 2 }, spec: { replicas: 0 }, status: { observedGeneration: observed } }] });
  const answering = (exec: string) => {
    access.kubectl.mockImplementation(async (target, args) => {
      said.push({ reach: target as Reach, args });
      if (args[0] === 'get' && args[1] === 'deployment') return JSON.stringify({ spec: { selector: { matchLabels: { app: 'open-webui-a1' } } } });
      if (args[0] === 'get' && args[1] === 'pods') return PODS;
      return exec;
    });
    const webui = scriptedRollout([[webuiAt(1), webuiAt(2)]]);
    const watched: unknown[] = [];
    access.chartCluster.mockImplementation((target) => {
      watched.push(target);
      return { ...webui, helm: async () => '' };
    });
    return { webui, watched };
  };

  it('waits for Open WebUI\'s rollout, then asks its Ready pod, on the cluster it was handed, and never applies or restarts anything, as the cluster worker serves it', async () => {
    const { webui, watched } = answering('OK: pushed web search config via Open WebUI admin API');
    await clusterActivities(steps(), mock<ClusterSetup>()).PushOpenWebUiSettingsActivity({ name: 'chat', namespace: 'chat-1', clusterId: 'machine-desk', reach: DESK, webuiEnableWebSearch: true });
    expect(said.every((call) => call.reach === DESK)).toBe(true);
    expect(watched).toEqual([DESK]);
    expect(webui.listed.filter((path) => path.startsWith('/apis/apps/v1/namespaces/chat-1/deployments'))).toHaveLength(1);
    expect(said.at(-1)!.args.slice(0, 4)).toEqual(['exec', '-n', 'chat-1', 'open-webui-new']);
    expect(said.some((call) => call.args.includes('restart'))).toBe(false);
    expect(infra.deploy).not.toHaveBeenCalled();
  });

  it('fails as temporary when Open WebUI refused the connection, so only this step is asked again', async () => {
    answering('koala-reach-failed {"url": "http://localhost:8080/api/v1/retrieval/config", "said": "[Errno 111] Connection refused", "code": "ECONNREFUSED"}');
    const refused = await PushOpenWebUiSettingsActivity({ name: 'chat', namespace: 'chat-1', clusterId: 'machine-desk', reach: DESK, webuiEnableWebSearch: true }, steps()).then(() => undefined, (err: unknown) => err);
    expect(failureOf(refused).kind).toBe('temporary');
    expect(infra.deploy).not.toHaveBeenCalled();
  });
});

describe('an app\'s stack, as the cluster worker serves its steps', () => {
  const stopsWhenCancelled = (activity: MockActivityEnvironment) => {
    infra.deploy.mockImplementation((_stack, options) => new Promise((_done, refuse) => {
      options!.signal!.addEventListener('abort', () => refuse(new Error('terraform was stopped')), { once: true });
      activity.cancel();
    }));
  };

  it('resizing applies the stack the app was deployed as, and stops applying it when the step is cancelled', async () => {
    const activity = new MockActivityEnvironment();
    stopsWhenCancelled(activity);
    await expect(activity.run(clusterActivities(steps(), mock<ClusterSetup>()).ResizeDiskActivity, { name: 'shop', clusterId: 'machine-desk', reach: DESK, clusterName: 'desk', strategy: 'native', appType: 'wordpress', storage: { db: '20Gi' }, logFile: LOG, deploymentId: 'd1' })).rejects.toThrow();
    expect(infra.deploy).toHaveBeenCalledWith('app-desk-d1', expect.anything());
    expect(infra.deploy.mock.calls[0]![1]!.signal?.aborted).toBe(true);
  });

  it('syncing settings applies the stack the app was deployed as, and stops applying it when the step is cancelled', async () => {
    const activity = new MockActivityEnvironment();
    stopsWhenCancelled(activity);
    await expect(activity.run(clusterActivities(steps(), mock<ClusterSetup>()).SyncConfigActivity, { name: 'chat', namespace: 'chat-1', clusterId: 'machine-desk', reach: DESK, clusterName: 'desk', strategy: 'native', appType: 'openwebui', logFile: LOG, deploymentId: 'd2' })).rejects.toThrow();
    expect(infra.deploy).toHaveBeenCalledWith('app-desk-d2', expect.anything());
    expect(infra.deploy.mock.calls[0]![1]!.signal?.aborted).toBe(true);
  });

  it('removing the app destroys the stack it was deployed as', async () => {
    const done = await new MockActivityEnvironment().run(clusterActivities(steps(), mock<ClusterSetup>()).DestroyAppActivity, { name: 'shop', clusterId: 'machine-desk', clusterName: 'desk', strategy: 'native', logFile: LOG, deploymentId: 'd1', namespace: 'shop-1a2b3c', reach: DESK });
    expect(done).toMatchObject({ status: 'destroyed' });
    expect(infra.destroy).toHaveBeenCalledWith('app-desk-d1', expect.anything());
  });
});

describe('building a project\'s image', () => {
  const run = { projectId: 'p1', giteaOwner: 'acme', giteaRepo: 'shop', commitSha: 'a'.repeat(40), ref: 'main', logFile: LOG, runId: 'run-1' };

  beforeEach(() => {
    gitea.getRegistryHosts.mockResolvedValue({ push: 'gitea-http.gitea:3000', pull: '127.0.0.1:31737' });
    gitea.getRawFile.mockImplementation(async (_owner: string, _repo: string, file: string) => (file === 'Dockerfile' ? 'FROM scratch' : null));
    gitea.createDeployToken.mockResolvedValue({ name: 'build-token', token: 't0ken' });
    gitea.revokeToken.mockResolvedValue(undefined);
    access.own.mockReturnValue(KOALA);
    access.follow.mockResolvedValue(mock<Followed>());
  });

  it('runs the build job on the cluster Koala runs in, follows its log there, and cleans up there', async () => {
    access.kubectl.mockImplementation(async (target, args) => {
      said.push({ reach: target as Reach, args });
      if (args[0] === 'get' && args[1] === 'pods' && args.includes('jsonpath={.items[0].metadata.name}')) return 'build-shop-aaaaaaaa-run1-x';
      if (args[0] === 'get' && args[1] === 'job') return '1|';
      return '';
    });
    const built = await RunPipelineActivity(run, steps());
    expect(built).toEqual({ status: 'succeeded', imageTag: `127.0.0.1:31737/acme/shop:${'a'.repeat(40)}` });
    expect(access.apply).toHaveBeenCalledWith(KOALA, expect.stringContaining('kind: Job') as unknown);
    expect(access.follow).toHaveBeenCalledWith(KOALA, ['logs', '-f', 'build-shop-aaaaaaaa-run1-x', '-n', 'pipeline-builds', '--all-containers=true'], expect.any(Function) as unknown);
    expect(said.every((call) => call.reach === KOALA)).toBe(true);
    expect(said.slice(-2).map((call) => call.args.slice(0, 2).join(' '))).toEqual(['delete job', 'delete secret']);
    expect(gitea.revokeToken).toHaveBeenCalledWith('build-token');
  });

  it('fails when Koala\'s own cluster cannot be reached, having revoked the token it made', async () => {
    access.apply.mockRejectedValue(new ClusterUnreachable('machine-dev1', 'no-account', 'this process is not running inside Koala\'s cluster'));
    await expect(RunPipelineActivity(run, steps())).rejects.toThrow('not running inside Koala\'s cluster');
    expect(gitea.revokeToken).toHaveBeenCalledWith('build-token');
  });
});
