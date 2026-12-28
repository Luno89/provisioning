import { mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { beforeEach, describe, expect, it } from 'vitest';
import { mock, type MockProxy } from 'vitest-mock-extended';
import { scriptedRollout } from '@koala/provision/testing';
import type { MachineGpu } from '@koala/engine-core';
import type { ClusterAccess, Provisioner, ProvisioningRecord, Reach } from '../infrastructure/index.js';
import { readyGpus } from './machine-gpus.js';
import { VerifyGpuRuntimeActivity } from './VerifyGpuRuntimeActivity.js';

const DESK: Reach = { clusterId: 'machine-desk', kind: 'machine', kubeconfig: 'apiVersion: v1\nkind: Config\n' };
const DEVICE = { deviceId: 'device-desk', name: 'desk' };

let access: MockProxy<ClusterAccess>;
let said: Array<{ reach: Reach; args: readonly string[] }>;
let notes: string[];

const note = (line: string) => { notes.push(...line.split('\n')); };
const nvidia = (count: number, more: Partial<MachineGpu> = {}): MachineGpu => ({ vendor: 'nvidia', model: 'NVIDIA GeForce RTX 4090', memoryMiB: 24564, resource: 'nvidia.com/gpu', count, runtime: true, ...more });
const r9700 = (count = 1): MachineGpu => ({ vendor: 'amd', model: 'AMD Radeon AI PRO R9700', memoryMiB: 32624, resource: 'amd.com/gpu-ai-pro-r9700', count, runtime: true });
const ready = (gpus: readonly MachineGpu[]) => readyGpus({ access, reach: DESK, machine: 'desk', note }, gpus);

beforeEach(() => {
  access = mock<ClusterAccess>();
  said = [];
  notes = [];
  access.apply.mockResolvedValue('');
  access.kubectl.mockResolvedValue('');
});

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
const recordApplies = () => {
  const applied: string[] = [];
  access.apply.mockImplementation(async (target, manifest) => { said.push({ reach: target as Reach, args: ['apply'] }); applied.push(manifest); return ''; });
  return applied;
};

describe('readying the GPUs a machine reports, as Koala sets it up', () => {
  it('applies nothing and watches nothing on a machine that reports no GPU', async () => {
    await ready([]);
    expect(access.apply).not.toHaveBeenCalled();
    expect(access.chartCluster).not.toHaveBeenCalled();
    expect(notes).toEqual(['desk reports no GPU pods can be given, so there is nothing to ready']);
  });

  it('applies the vendor\'s device plugin on the cluster it was handed and is ready once the node advertises every GPU the machine reports', async () => {
    const applied = recordApplies();
    machine([node(0), plugin(1, 1, 1), running], [node(1), plugin(1, 1, 1), running], [node(2), plugin(1, 1, 1), running]);
    await ready([nvidia(2)]);
    expect(notes).toContain('desk advertises 2 NVIDIA GPUs to the scheduler, as nvidia.com/gpu');
    expect(applied[0]).toContain('nvidia-device-plugin-daemonset');
    expect(said.map((call) => call.args[0])).toEqual(['apply', 'watch']);
    expect(said.every((call) => call.reach === DESK)).toBe(true);
  });

  it('readies only the cards pods can be given, leaving a card without NVIDIA\'s CDI support to the deploy that would ask for it', async () => {
    const applied = recordApplies();
    machine([node(1), plugin(1, 1, 1), running]);
    await ready([nvidia(1), nvidia(1, { model: 'NVIDIA RTX A2000', runtime: false })]);
    expect(applied).toHaveLength(1);
    expect(notes).toContain('desk advertises 1 NVIDIA GPU to the scheduler, as nvidia.com/gpu');
  });

  it('is not ready while the plugin it applied has not rolled out, even though the plugin from before still advertises the GPUs', async () => {
    machine([node(2), plugin(2, 1, 0), running], [node(2), plugin(2, 2, 1), running]);
    await ready([nvidia(2)]);
    expect(notes).toEqual([
      'the NVIDIA device plugin is not running its new spec yet: daemonset/nvidia-device-plugin-daemonset has not seen its new spec',
      'desk advertises 2 NVIDIA GPUs to the scheduler, as nvidia.com/gpu',
    ]);
  });

  it('fails with what to do when k3s there has no NVIDIA runtime for the plugin', async () => {
    machine([node(0), plugin(1, 1, 0), pluginPod({ phase: 'Pending' })], [node(0), plugin(1, 1, 0), pluginPod({ phase: 'Pending' }), { kind: 'Event', metadata: { name: 'x.1', namespace: 'kube-system' }, reason: 'FailedCreatePodSandBox', message: 'failed to get sandbox runtime: no runtime for "nvidia" is configured' }]);
    await expect(ready([nvidia(1)]))
      .rejects.toThrow(/^the NVIDIA device plugin cannot run on desk: failed to get sandbox runtime: no runtime for "nvidia" is configured\. Run the command from My Machines again on it, .*restart k3s there once it is installed, then set desk up again\.$/);
  });

  it('fails with what to do once the plugin\'s pod has crashed on three tries, and watches only the nodes, the plugin, its pods and their events', async () => {
    const cluster = machine([node(0), plugin(1, 1, 0), crashing(6)], [node(0), plugin(1, 1, 0), crashing(7)], [node(0), plugin(1, 1, 0), crashing(8)], [node(0), plugin(1, 1, 0), crashing(9)]);
    await expect(ready([nvidia(1)]))
      .rejects.toThrow(/^the NVIDIA device plugin cannot run on desk: .*CrashLoopBackOff.*on 3 tries.*\. What Koala could read of it is below\.\nnvidia-device-plugin-daemonset-x waits in CrashLoopBackOff: back-off restarting failed container$/);
    expect(cluster.listed.sort()).toEqual([
      '/api/v1/namespaces/kube-system/events?fieldSelector=involvedObject.kind%3DPod',
      '/api/v1/namespaces/kube-system/pods?labelSelector=name%3Dnvidia-device-plugin-ds',
      '/api/v1/nodes?',
      '/apis/apps/v1/namespaces/kube-system/daemonsets?fieldSelector=metadata.name%3Dnvidia-device-plugin-daemonset',
    ]);
  });

  it('fails, saying why, when the cluster refuses to show the GPUs\' state', async () => {
    access.chartCluster.mockReturnValue({ helm: async () => '', kubectl: async () => { throw new Error('Error from server (Forbidden): nodes is forbidden'); }, watch: async () => { throw new Error('a refused list opens no watch'); } });
    await expect(ready([nvidia(1)])).rejects.toThrow('the NVIDIA GPUs of desk could not be watched: Error from server (Forbidden): nodes is forbidden');
  });

  it('on AMD applies the plugin naming each product\'s own resource and counts only the resource the machine reports, never the integrated GPU\'s', async () => {
    const applied = recordApplies();
    const amdNode = (product: number) => ({ kind: 'Node', metadata: { name: 'desk' }, status: { allocatable: { cpu: '32', 'amd.com/gpu': '1', ...(product ? { 'amd.com/gpu-ai-pro-r9700': String(product) } : {}) } } });
    const amdPlugin = { kind: 'DaemonSet', metadata: { name: 'amdgpu-device-plugin-daemonset', namespace: 'kube-system', generation: 1 }, status: { observedGeneration: 1, desiredNumberScheduled: 1, updatedNumberScheduled: 1, numberAvailable: 1 } };
    const amdPod = { kind: 'Pod', metadata: { name: 'amdgpu-device-plugin-daemonset-x', namespace: 'kube-system', ownerReferences: [{ kind: 'DaemonSet', name: 'amdgpu-device-plugin-daemonset' }] }, status: { phase: 'Running', containerStatuses: [{ ready: true, restartCount: 0, state: { running: {} } }] } };
    machine([amdNode(0), amdPlugin, amdPod], [amdNode(1), amdPlugin, amdPod]);
    await ready([r9700()]);
    expect(applied[0]).toContain('--resource_naming_strategy=product');
    expect(notes).toEqual([
      'the node advertises 0 of the 1 AMD GPU asked for so far, as amd.com/gpu-ai-pro-r9700',
      'desk advertises 1 AMD GPU to the scheduler, as amd.com/gpu-ai-pro-r9700',
    ]);
  });

  describe('saying why the plugin\'s pod is not available', () => {
    const POD = 'amdgpu-device-plugin-daemonset-zvxlw';
    const amdNode = (product: number) => ({ kind: 'Node', metadata: { name: 'desk' }, status: { allocatable: { 'amd.com/gpu-ai-pro-r9700': String(product) } } });
    const amdPlugin = (available: number) => ({ kind: 'DaemonSet', metadata: { name: 'amdgpu-device-plugin-daemonset', namespace: 'kube-system', generation: 1 }, status: { observedGeneration: 1, desiredNumberScheduled: 1, updatedNumberScheduled: 1, numberAvailable: available } });
    const amdPod = (isReady: boolean, container: Record<string, unknown>) => ({ kind: 'Pod', metadata: { name: POD, namespace: 'kube-system', ownerReferences: [{ kind: 'DaemonSet', name: 'amdgpu-device-plugin-daemonset' }] }, status: { phase: 'Running', conditions: [{ type: 'Ready', status: isReady ? 'True' : 'False' }], containerStatuses: [{ name: 'amdgpu-dp-cntr', image: 'docker.io/rocm/k8s-device-plugin:1.31.0.6', ready: isReady, ...container }] } });
    const amdRunning = amdPod(true, { restartCount: 2, state: { running: {} } });
    const backOff = (restarts: number) => ({ restartCount: restarts, state: { waiting: { reason: 'CrashLoopBackOff', message: `back-off ${10 * restarts}s restarting failed container=amdgpu-dp-cntr pod=${POD}_kube-system(1)` } } });
    const ended = (terminated: Record<string, unknown>) => ({ lastState: { terminated: { finishedAt: '2026-12-14T10:00:00Z', ...terminated } } });
    const warned = (id: string, reason: string, message: string, at: string, about = POD) => ({ kind: 'Event', metadata: { name: `${about}.${id}`, namespace: 'kube-system', creationTimestamp: at }, type: 'Warning', reason, message, involvedObject: { kind: 'Pod', name: about }, lastTimestamp: at });
    const normal = { kind: 'Event', metadata: { name: `${POD}.pulled`, namespace: 'kube-system' }, type: 'Normal', reason: 'Pulled', message: 'Container image already present on machine', involvedObject: { kind: 'Pod', name: POD }, lastTimestamp: '2026-12-14T10:00:05Z' };
    const NO_KFD = 'failed to create containerd task: failed to create shim task: OCI runtime create failed: error mounting "/dev/kfd": no such file or directory';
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
      await ready([r9700()]);
      expect(notes).toEqual([
        `the AMD device plugin is not running its new spec yet: daemonset/amdgpu-device-plugin-daemonset has 0 of 1 available; ${POD} crashed 1 of 3 tries`,
        `${POD} waits in CrashLoopBackOff: back-off 10s restarting failed container=amdgpu-dp-cntr pod=${POD}_kube-system(1); it last ended with exit code 128 (StartError): ${NO_KFD}`,
        `${POD} was warned: BackOff: Back-off restarting failed container amdgpu-dp-cntr in pod ${POD}_kube-system(1); FailedMount: MountVolume.SetUp failed for volume "kfd" : hostPath type check failed: /dev/kfd is not a character device`,
        'the AMD device plugin is not running its new spec yet: daemonset/amdgpu-device-plugin-daemonset has 0 of 1 available',
        'desk advertises 1 AMD GPU to the scheduler, as amd.com/gpu-ai-pro-r9700',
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
      const failed = await ready([r9700()]).then(() => undefined, (err: unknown) => err);
      const told = (failed as Error).message.split('\n');
      expect(told[0]).toBe(`the AMD device plugin cannot run on desk: ${POD}: CrashLoopBackOff, on 3 tries. The AMD device plugin itself crashed: its log, below, ends in a Go panic, a fault of the plugin and not of the driver. The panic names inotify: desk may have used up its inotify instances; raise fs.inotify.max_user_instances there (sysctl), then set desk up again.`);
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
      const failed = await ready([r9700()]).then(() => undefined, (err: unknown) => err);
      expect((failed as Error).message).toBe([
        `the AMD device plugin cannot run on desk: ${POD}: CrashLoopBackOff, on 3 tries. Restart k3s on it once the AMD kernel driver is loaded.`,
        `${POD} waits in CrashLoopBackOff: back-off 30s restarting failed container=amdgpu-dp-cntr pod=${POD}_kube-system(1); it last ended with exit code 1 (Error)`,
        'the end of its log before it last ended:',
        'I1214 starting the AMD GPU device plugin',
        'F1214 no AMD GPU found: /sys/class/kfd/kfd/topology/nodes is empty',
        `${POD} was warned: BackOff: Back-off restarting failed container`,
      ].join('\n'));
      expect(read.at(-1)).toEqual(['logs', POD, '-n', 'kube-system', '-c', 'amdgpu-dp-cntr', '--previous', '--tail', '20']);
      expect(notes).toContain('the end of its log before it last ended:');
      expect(notes).toContain('F1214 no AMD GPU found: /sys/class/kfd/kfd/topology/nodes is empty');
    });

    it('says the log a crashed container wrote could not be read, and why, rather than leave it out', async () => {
      withLogs([
        [amdNode(0), amdPlugin(0), amdPod(false, { ...backOff(1), ...ended({ exitCode: 2, reason: 'Error', message: 'plugin exited' }) })],
        [amdNode(1), amdPlugin(1), amdRunning],
      ], async () => { throw new Error('unable to retrieve container logs for containerd://4f2a'); });
      await ready([r9700()]);
      expect(notes.slice(1, 3)).toEqual([
        `${POD} waits in CrashLoopBackOff: back-off 10s restarting failed container=amdgpu-dp-cntr pod=${POD}_kube-system(1); it last ended with exit code 2 (Error): plugin exited`,
        'its log before it last ended could not be read: unable to retrieve container logs for containerd://4f2a',
      ]);
    });

    it('fails at once when the plugin\'s image cannot be pulled, with the warning that says why', async () => {
      withLogs([
        [amdNode(0), amdPlugin(0), amdPod(false, { restartCount: 0, state: { waiting: { reason: 'ImagePullBackOff', message: 'Back-off pulling image "docker.io/rocm/k8s-device-plugin:1.31.0.6"' } } }),
          warned('a', 'Failed', 'Failed to pull image "docker.io/rocm/k8s-device-plugin:1.31.0.6": rpc error: code = NotFound desc = failed to pull and unpack image "docker.io/rocm/k8s-device-plugin:1.31.0.6": not found', '2026-12-14T10:00:01Z'),
          warned('b', 'Failed', 'Error: ImagePullBackOff', '2026-12-14T10:00:02Z')],
      ], async () => 'never asked');
      const failed = await ready([r9700()]).then(() => undefined, (err: unknown) => err);
      expect((failed as Error).message).toBe([
        `the AMD device plugin cannot run on desk: ${POD}: ImagePullBackOff, its image docker.io/rocm/k8s-device-plugin:1.31.0.6 could not be pulled: Back-off pulling image "docker.io/rocm/k8s-device-plugin:1.31.0.6". Koala could not pull the plugin's pinned image docker.io/rocm/k8s-device-plugin:1.31.0.6 from docker.io: check that desk reaches docker.io, then set desk up again.`,
        `${POD} was warned: Failed: Error: ImagePullBackOff; Failed: Failed to pull image "docker.io/rocm/k8s-device-plugin:1.31.0.6": rpc error: code = NotFound desc = failed to pull and unpack image "docker.io/rocm/k8s-device-plugin:1.31.0.6": not found`,
      ].join('\n'));
    });
  });
});

describe('a deploy checking the GPUs it asks for are advertised', () => {
  const logFile = () => join(mkdtempSync(join(tmpdir(), 'koala-gpus-')), 'deploy.log');
  const DEPLOY = { clusterId: 'machine-desk', reach: DESK, vendor: 'nvidia' as const, resource: 'nvidia.com/gpu', count: 1, machine: 'desk', app: 'llm', device: DEVICE };
  const pluginThere = () => access.kubectl.mockImplementation(async (_target, args) => (args.includes('nvidia-device-plugin-daemonset') ? 'daemonset.apps/nvidia-device-plugin-daemonset\n' : ''));
  const setup = (ended: { state: 'up' } | { state: 'failed'; why: string }) => {
    const provisioner = mock<Provisioner>();
    provisioner.ensure.mockResolvedValue({ id: 'provision-machine-desk~2' } as ProvisioningRecord);
    provisioner.settled.mockResolvedValue(ended);
    return provisioner;
  };

  it('applies nothing, and goes on once the node advertises what the app asks', async () => {
    pluginThere();
    const provisioner = setup({ state: 'up' });
    machine([node(0), plugin(1, 1, 1), running], [node(1), plugin(1, 1, 1), running]);
    const log = logFile();
    await VerifyGpuRuntimeActivity({ ...DEPLOY, logFile: log }, { access, provisioner });
    expect(access.apply).not.toHaveBeenCalled();
    expect(provisioner.ensure).not.toHaveBeenCalled();
    expect(readFileSync(log, 'utf8')).toContain('[gpus] desk advertises 1 NVIDIA GPU to the scheduler, as nvidia.com/gpu');
  });

  it('has Koala set the machine up when its plugin is not there, then checks what the setup readied', async () => {
    const provisioner = setup({ state: 'up' });
    provisioner.settled.mockImplementation(async () => { pluginThere(); return { state: 'up' }; });
    machine([node(1), plugin(1, 1, 1), running]);
    const log = logFile();
    await VerifyGpuRuntimeActivity({ ...DEPLOY, logFile: log }, { access, provisioner });
    expect(provisioner.ensure).toHaveBeenCalledWith({ kind: 'machine', clusterId: 'machine-desk', machine: 'desk', deviceId: 'device-desk' }, 'missing');
    expect(access.apply).not.toHaveBeenCalled();
    expect(readFileSync(log, 'utf8').split('\n').filter(Boolean)).toEqual([
      '[gpus] the NVIDIA device plugin is not on desk yet: waiting for Koala to set desk up, which readies its GPUs',
      '[gpus] desk advertises 1 NVIDIA GPU to the scheduler, as nvidia.com/gpu',
    ]);
  });

  it('has Koala set the machine up for an app that starts without its GPU, and lets the app go on at once', async () => {
    const provisioner = setup({ state: 'failed', why: 'never waited on' });
    const log = logFile();
    await VerifyGpuRuntimeActivity({ ...DEPLOY, app: 'photos', startsWithout: true, logFile: log }, { access, provisioner });
    expect(provisioner.ensure).toHaveBeenCalledWith({ kind: 'machine', clusterId: 'machine-desk', machine: 'desk', deviceId: 'device-desk' }, 'missing');
    expect(provisioner.settled).not.toHaveBeenCalled();
    expect(access.chartCluster).not.toHaveBeenCalled();
    expect(readFileSync(log, 'utf8')).toBe('[gpus] the NVIDIA device plugin is not on desk yet: Koala sets desk up, which readies its GPUs, while photos starts\n');
  });

  it('leaves a machine whose plugin is there alone for an app that starts without its GPU, though none is free', async () => {
    pluginThere();
    const provisioner = setup({ state: 'up' });
    await VerifyGpuRuntimeActivity({ ...DEPLOY, startsWithout: true }, { access, provisioner });
    expect(provisioner.ensure).not.toHaveBeenCalled();
    expect(access.chartCluster).not.toHaveBeenCalled();
  });

  it('fails with the setup\'s reason when Koala could not set the machine up', async () => {
    const provisioner = setup({ state: 'failed', why: 'desk\'s GPUs: the NVIDIA device plugin cannot run on desk' });
    await expect(VerifyGpuRuntimeActivity(DEPLOY, { access, provisioner }))
      .rejects.toThrow('Koala could not ready the GPUs of desk, which llm needs: desk\'s GPUs: the NVIDIA device plugin cannot run on desk');
    expect(access.chartCluster).not.toHaveBeenCalled();
  });

  it('fails with what to do when the plugin still is not there after the setup', async () => {
    const provisioner = setup({ state: 'up' });
    await expect(VerifyGpuRuntimeActivity(DEPLOY, { access, provisioner }))
      .rejects.toThrow('the NVIDIA device plugin is not on desk though Koala has set desk up: desk does not report the NVIDIA GPUs this deploy asks for. Check what My Machines shows of desk, then deploy again.');
  });

  it('says to deploy again once a plugin that crashes after the setup is fixed', async () => {
    pluginThere();
    machine([node(0), plugin(1, 1, 0), pluginPod({ phase: 'Pending' })], [node(0), plugin(1, 1, 0), pluginPod({ phase: 'Pending' }), { kind: 'Event', metadata: { name: 'x.1', namespace: 'kube-system' }, reason: 'FailedCreatePodSandBox', message: 'failed to get sandbox runtime: no runtime for "nvidia" is configured' }]);
    await expect(VerifyGpuRuntimeActivity(DEPLOY, { access, provisioner: setup({ state: 'up' }) })).rejects.toThrow(/then deploy again\.$/);
  });

  it('refuses a deploy that did not say which resource its GPUs are offered under, touching nothing', async () => {
    await expect(VerifyGpuRuntimeActivity({ clusterId: 'machine-desk', reach: DESK, vendor: 'amd', count: 1 }, { access, provisioner: setup({ state: 'up' }) })).rejects.toThrow('the deploy did not say which resource its GPUs are offered to pods under: deploy it again, and Koala takes it from what the machine reports');
    expect(access.kubectl).not.toHaveBeenCalled();
  });

  it('refuses a deploy that did not say how many GPUs it uses, touching nothing', async () => {
    await expect(VerifyGpuRuntimeActivity({ clusterId: 'machine-desk', reach: DESK, vendor: 'nvidia' }, { access, provisioner: setup({ state: 'up' }) })).rejects.toThrow('the deploy did not say how many GPUs it uses: deploy it again, saying 1 or more. Koala runs no model on CPU.');
    expect(access.kubectl).not.toHaveBeenCalled();
  });
});
