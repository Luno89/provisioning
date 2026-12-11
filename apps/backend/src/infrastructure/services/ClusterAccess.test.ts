import { mkdtempSync, readFileSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Readable } from 'node:stream';
import { describe, expect, it, vi } from 'vitest';
import { mock } from 'vitest-mock-extended';
import { KUBE_TOOLS } from '@koala/provision';
import { encryptValue, type ClusterMetadata, type DependencyReporter, type Processes, type Streams } from '../../platform/index.js';
import { startedMachine } from '../lib/cluster-places.js';
import { MemoryInfrastructureStore } from '../testing/memory-store.js';
import { failureOf } from '@koala/engine-core/failures';
import { containing } from '../../platform/lib/test-matchers.js';
import { ClusterAccess, clusterAccessFrom, clusterAccessOfKubeconfig, ownClusterAnswers, rootClusterAnswers, runnersByRecord, type ClusterAccessDeps } from './ClusterAccess.js';

const spawned = vi.hoisted(() => ({ runs: [] as Array<{ command: string; args: readonly string[] }> }));

vi.mock('../../platform/index.js', async (actual) => ({
  ...(await actual<typeof import('../../platform/index.js')>()),
  nodeProcesses: { run: async (run: { command: string; args: readonly string[] }) => { spawned.runs.push(run); return { code: 0, stdout: 'spawned', stderr: '' }; } },
}));

const KEY = 'test-key' as never;
const ADMIN = 'apiVersion: v1\nkind: Config\nclusters: []\n';
const OK = { code: 0, stdout: 'ok', stderr: '' };
const tools = { kubectl: '/bin/kubectl', helm: '/bin/helm' };

const cluster = (overrides: Partial<ClusterMetadata>): ClusterMetadata =>
  ({ id: 'machine-dev2', name: 'machine-dev2', machineId: 'dev2', status: 'healthy', ownerId: 'owner', createdAt: 't', ...overrides }) as ClusterMetadata;

function hearing(): { heard: string[]; dependencies: DependencyReporter } {
  const heard: string[] = [];
  return {
    heard,
    dependencies: {
      failed: (dependency, err) => { heard.push(`${dependency} failed: ${(err as Error).message}`); return err; },
      answered: (dependency) => { heard.push(`${dependency} answered`); },
    },
  };
}

async function door(overrides: Partial<ClusterAccessDeps> = {}, records: ClusterMetadata[] = []) {
  const store = new MemoryInfrastructureStore();
  for (const record of records) await store.saveCluster(record);
  const processes = mock<Processes>();
  processes.run.mockResolvedValue(OK);
  const streams = mock<Streams>();
  const folder = mkdtempSync(join(tmpdir(), 'koala-cluster-access-'));
  const access = new ClusterAccess({ clusters: store, here: { koalaMachineId: 'dev1', root: false }, folder, processes, streams, tools, dataKey: KEY, ...overrides });
  return { access, processes, streams, folder };
}

describe('ClusterAccess: how to reach a cluster, worked out where the records are', () => {
  it('opens a machine\'s sealed kubeconfig into the reach it hands on', async () => {
    const { access } = await door({}, [cluster({ kubeconfigEnc: encryptValue(ADMIN, KEY) })]);
    expect(await access.reach('machine-dev2')).toEqual({ clusterId: 'machine-dev2', kind: 'machine', kubeconfig: ADMIN });
  });

  it('names Koala\'s own cluster, which needs nothing handed on', async () => {
    const { access } = await door({}, [cluster({ id: 'machine-dev1', machineId: 'dev1' })]);
    expect(await access.reach('machine-dev1')).toEqual({ clusterId: 'machine-dev1', kind: 'koala' });
  });

  it('names Koala\'s own cluster by its id in a process that holds no cluster records', async () => {
    const { access } = await door({ clusters: undefined, dataKey: undefined });
    expect(await access.reach('machine-dev1')).toEqual({ clusterId: 'machine-dev1', kind: 'koala' });
  });

  it('refuses, saying why, a stopped machine, another kind of cluster, one it has no record of, and anything without the records or the key', async () => {
    const { access } = await door({}, [cluster({ status: 'stopped' }), { id: 'old', name: 'old', status: 'healthy', ownerId: 'owner', createdAt: 't' }]);
    await expect(access.reach('machine-dev2')).rejects.toMatchObject({ name: 'ClusterUnreachable', why: 'stopped', message: 'machine-dev2 is stopped until something runs on it' });
    await expect(access.reach('old')).rejects.toMatchObject({ why: 'other-kind' });
    await expect(access.reach('nowhere')).rejects.toMatchObject({ why: 'unknown' });
    await expect((await door({ clusters: undefined })).access.reach('machine-dev2')).rejects.toMatchObject({ why: 'no-records' });
    await expect((await door({ dataKey: undefined }, [cluster({ kubeconfigEnc: encryptValue(ADMIN, KEY) })])).access.reach('machine-dev2')).rejects.toMatchObject({ why: 'no-key' });
  });
});

describe('ClusterAccess: running kubectl and helm with a reach, wherever it was worked out', () => {
  it('writes a machine\'s kubeconfig where only its owner reads it, and runs kubectl with it', async () => {
    const { access, processes, folder } = await door({ clusters: undefined, dataKey: undefined });
    expect(await access.kubectl(startedMachine('machine-dev2', ADMIN), ['get', 'pods'], 'x')).toBe('ok');
    const where = join(folder, 'kubeconfig-machine-machine-dev2');
    expect(processes.run).toHaveBeenCalledWith({ command: tools.kubectl, args: ['--kubeconfig', where, 'get', 'pods'], input: 'x' });
    expect(readFileSync(where, 'utf8')).toBe(ADMIN);
    expect(statSync(where).mode & 0o777).toBe(0o600);
  });

  it('reaches Koala\'s own cluster through its pod\'s account, and refuses in a process outside any pod', async () => {
    const inPod = await door({ serviceAccount: { host: '10.43.0.1', port: '443', caFile: '/sa/ca.crt', tokenFile: '/sa/token' } });
    await inPod.access.helm({ clusterId: 'machine-dev1', kind: 'koala' }, ['list', '-A']);
    expect(readFileSync(join(inPod.folder, 'kubeconfig-koala'), 'utf8')).toContain('server: https://10.43.0.1:443');
    const outside = await door();
    await expect(outside.access.kubectl({ clusterId: 'machine-dev1', kind: 'koala' }, ['get', 'ns'])).rejects.toMatchObject({ why: 'no-account' });
  });

  it('reaches root\'s own cluster with the kubeconfig root was given, and refuses when none was', async () => {
    const onRoot = await door({ here: { root: true }, rootKubeconfig: '/etc/koala/root-cluster.yaml' });
    expect(await onRoot.access.kubeconfigOf({ clusterId: 'root', kind: 'root' })).toBe('/etc/koala/root-cluster.yaml');
    await expect((await door({ here: { root: true } })).access.kubeconfigOf('root')).rejects.toMatchObject({ why: 'not-configured' });
  });

  it('works out the reach first when given a cluster\'s id, and runs nothing when it cannot', async () => {
    const { access, processes } = await door({}, [cluster({ status: 'stopped' })]);
    await expect(access.kubectl('machine-dev2', ['get', 'ns'])).rejects.toMatchObject({ why: 'stopped' });
    expect(processes.run).not.toHaveBeenCalled();
  });

});

describe('ClusterAccess: the cluster a chart is applied to', () => {
  it('is a machine reached by the kubeconfig a program was handed, through the repository\'s own kubectl and helm', async () => {
    const { access, target } = clusterAccessOfKubeconfig(ADMIN, 'desk');
    expect(target).toEqual({ clusterId: 'desk', kind: 'machine', kubeconfig: ADMIN });
    spawned.runs = [];
    expect(await access.chartCluster(target).kubectl(['get', 'namespaces'])).toBe('spawned');
    const [run] = spawned.runs;
    expect(run!.command).toMatch(/\/bin\/kubectl$/);
    expect(run!.args.slice(2)).toEqual(['get', 'namespaces']);
    expect(readFileSync(run!.args[1]!, 'utf8')).toBe(ADMIN);
    expect(access.ownId()).toBeUndefined();
  });
});

describe('ClusterAccess: what a workflow is handed', () => {
  it('names the cluster this process runs in, root\'s on root', async () => {
    expect((await door()).access.own()).toEqual({ clusterId: 'machine-dev1', kind: 'koala' });
    expect((await door({ here: { root: true } })).access.own()).toEqual({ clusterId: 'root', kind: 'root' });
  });

  it('hands over a machine, by name, as the machine to start, stopped or not, and opens nothing for it', async () => {
    const { access } = await door({ dataKey: undefined }, [cluster({ status: 'stopped' })]);
    expect(await access.handOver('machine-dev2')).toEqual({ clusterId: 'machine-dev2', machine: { deviceId: 'dev2', name: 'machine-dev2' } });
  });

  it('hands over anything else as its reach, and refuses what cannot be reached with why', async () => {
    const { access } = await door({ here: { root: true }, rootKubeconfig: '/etc/koala/root.yaml' }, [{ id: 'old', name: 'old', status: 'healthy', ownerId: 'owner', createdAt: 't' }]);
    expect(await access.handOver('root')).toEqual({ clusterId: 'root', reach: { clusterId: 'root', kind: 'root' } });
    await expect(access.handOver('old')).rejects.toMatchObject({ name: 'ClusterUnreachable', why: 'other-kind' });
  });
});

describe('ClusterAccess: a kubectl it starts and leaves running', () => {
  it('starts nothing for a cluster it cannot reach', async () => {
    const { access, streams } = await door({ serviceAccount: undefined });
    await expect(access.start('machine-dev1', ['logs', '-f', 'pod'])).rejects.toMatchObject({ name: 'ClusterUnreachable', why: 'no-account' });
    expect(streams.start).not.toHaveBeenCalled();
  });
});

describe('ClusterAccess: streams into and out of a cluster', () => {
  const machine = startedMachine('machine-dev2', ADMIN);

  it('pipes what it is given into kubectl on the machine\'s own kubeconfig, and fails naming the cluster when kubectl does', async () => {
    const { access, streams, folder } = await door({ clusters: undefined, dataKey: undefined });
    streams.pipe.mockResolvedValueOnce({ code: 0, stdout: 'copied', stderr: '' });
    const input = Readable.from(['bytes']);
    expect(await access.pipe(machine, ['cp', '-', 'pod:/data'], input)).toBe('copied');
    expect(streams.pipe).toHaveBeenCalledWith({ command: tools.kubectl, args: ['--kubeconfig', join(folder, 'kubeconfig-machine-machine-dev2'), 'cp', '-', 'pod:/data'], input: undefined }, input);
    streams.pipe.mockResolvedValueOnce({ code: 1, stdout: '', stderr: 'no such pod' });
    await expect(access.pipe(machine, ['cp', '-', 'pod:/data'], Readable.from(['bytes']))).rejects.toMatchObject({ name: 'ClusterCommandFailed', message: containing('no such pod') });
  });

  it('follows a kubectl on the cluster and watches a path of its API, saying how the watch ended', async () => {
    const { access, streams, folder } = await door({ clusters: undefined, dataKey: undefined });
    const stop = vi.fn();
    streams.follow.mockReturnValue({ pid: 7, stop, exited: Promise.resolve({ code: 1 }), ended: Promise.resolve({ code: 1, stdout: '', stderr: 'watch closed' }) });
    const heard: string[] = [];
    await access.follow(machine, ['logs', '-f', 'pod'], (chunk) => heard.push(chunk));
    const watch = await access.watch(machine, '/api/v1/namespaces?watch=1', (chunk) => heard.push(chunk));
    const where = join(folder, 'kubeconfig-machine-machine-dev2');
    expect(streams.follow.mock.calls.map(([run]) => run.args)).toEqual([['--kubeconfig', where, 'logs', '-f', 'pod'], ['--kubeconfig', where, 'get', '--raw=/api/v1/namespaces?watch=1']]);
    streams.follow.mock.calls[1]![1]('ADDED');
    expect(heard).toEqual(['ADDED']);
    expect(await watch.ended).toEqual({ code: 1, stderr: 'watch closed' });
    watch.stop();
    expect(stop).toHaveBeenCalled();
  });

  it('follows and watches nothing on a cluster it cannot reach', async () => {
    const { access, streams } = await door({}, [cluster({ status: 'stopped' })]);
    await expect(access.follow('machine-dev2', ['logs', '-f', 'pod'], () => undefined)).rejects.toMatchObject({ why: 'stopped' });
    await expect(access.watch('machine-dev2', '/api', () => undefined)).rejects.toMatchObject({ why: 'stopped' });
    expect(streams.follow).not.toHaveBeenCalled();
  });

  it('packages and renders a chart with the repository\'s own helm on no cluster, and says what helm said when it fails', async () => {
    const { access, processes } = await door();
    processes.run.mockResolvedValueOnce(OK).mockResolvedValueOnce({ code: 0, stdout: 'kind: Deployment', stderr: '' });
    await access.packageChart('/charts/koala', '/out');
    expect(await access.renderChart(['koala', '/charts/koala'])).toBe('kind: Deployment');
    expect(processes.run.mock.calls.map(([run]) => [run.command, run.args])).toEqual([[tools.helm, ['package', '/charts/koala', '-d', '/out']], [tools.helm, ['template', 'koala', '/charts/koala']]]);
    processes.run.mockResolvedValueOnce({ code: 1, stdout: '', stderr: 'Chart.yaml file is missing' });
    await expect(access.renderChart(['koala', '/charts/none'])).rejects.toThrow('Chart.yaml file is missing');
  });
});

describe('clusterAccessFrom: a process\'s ClusterAccess from its role and settings', () => {
  const settings = { here: { root: true }, serviceAccount: undefined, rootKubeconfig: '/etc/koala/root-cluster.yaml', chartSources: 'http://127.0.0.1:4100' };

  it('reaches root\'s cluster with the kubeconfig it was given on root, through the repository\'s own helm and its chart sources', async () => {
    const access = clusterAccessFrom(settings, { role: 'root' });
    expect(await access.kubeconfigOf({ clusterId: 'root', kind: 'root' })).toBe('/etc/koala/root-cluster.yaml');
    spawned.runs = [];
    await access.helm({ clusterId: 'root', kind: 'root' }, ['pull', 'x', '--repo', 'https://charts.example.org']);
    expect(spawned.runs).toEqual([{ command: KUBE_TOOLS.helm, args: ['--kubeconfig', '/etc/koala/root-cluster.yaml', 'pull', 'x', '--repo', 'http://127.0.0.1:4100/charts.example.org'], input: undefined }]);
  });

  it('never hands an instance root\'s kubeconfig, nor root one that was turned off', async () => {
    await expect(clusterAccessFrom(settings, { role: 'instance' }).kubeconfigOf({ clusterId: 'root', kind: 'root' })).rejects.toMatchObject({ why: 'not-configured' });
    await expect(clusterAccessFrom({ ...settings, rootKubeconfig: { off: 'root runs no cluster here' } }, { role: 'root' }).kubeconfigOf({ clusterId: 'root', kind: 'root' })).rejects.toMatchObject({ why: 'not-configured' });
  });

  it('works out a machine\'s reach from the records and data key it was given', async () => {
    const store = new MemoryInfrastructureStore();
    await store.saveCluster(cluster({ kubeconfigEnc: encryptValue(ADMIN, KEY) }));
    const access = clusterAccessFrom({ ...settings, here: { koalaMachineId: 'dev1', root: false } }, { role: 'instance', clusters: store, dataKey: KEY });
    expect(await access.reach('machine-dev2')).toEqual({ clusterId: 'machine-dev2', kind: 'machine', kubeconfig: ADMIN });
    expect(access.ownId()).toBe('machine-dev1');
  });
});

describe('ClusterAccess: the cluster a process runs in', () => {
  it('is refused, saying so, in a process that runs in no cluster of its own', async () => {
    expect(() => new ClusterAccess({ here: { root: false }, folder: '/nowhere', processes: mock<Processes>(), streams: mock<Streams>(), tools: { kubectl: 'k', helm: 'h' } }).own())
      .toThrow('this process runs in no cluster of its own');
  });

  it('is refused in a pod that was named neither its machine nor its pool place, whatever account the pod has', () => {
    const account = { host: '10.43.0.1', port: '443', caFile: '/sa/ca.crt', tokenFile: '/sa/token' };
    expect(() => new ClusterAccess({ here: { root: false }, folder: '/nowhere', processes: mock<Processes>(), streams: mock<Streams>(), tools: { kubectl: 'k', helm: 'h' }, serviceAccount: account }).own())
      .toThrow('was named neither the machine it runs on (INSTANCE_MACHINE_ID) nor its place on Koala\'s servers (POOL with INSTANCE_NAME)');
  });

  it('is the pool place\'s stand-in cluster in a pool instance', () => {
    const account = { host: '10.43.0.1', port: '443', caFile: '/sa/ca.crt', tokenFile: '/sa/token' };
    expect(new ClusterAccess({ here: { poolName: 'bob', root: false }, folder: '/nowhere', processes: mock<Processes>(), streams: mock<Streams>(), tools: { kubectl: 'k', helm: 'h' }, serviceAccount: account }).own())
      .toEqual({ clusterId: 'pool-bob', kind: 'koala' });
  });
});

describe('ClusterAccess: how this Koala\'s own cluster answers', () => {
  const account = { host: '10.43.0.1', port: '443', caFile: '/sa/ca.crt', tokenFile: '/sa/token' };
  const REFUSED = 'The connection to the server 10.43.0.1:443 was refused - did you specify the right host or port?';

  it('tells its dependency states each time its own cluster answers or fails a command, and nothing of a machine\'s', async () => {
    const { heard, dependencies } = hearing();
    const { access, processes } = await door({ serviceAccount: account }, [cluster({ kubeconfigEnc: encryptValue(ADMIN, KEY) })]);
    access.reportTo(dependencies);
    await access.kubectl(access.own(), ['get', 'pods']);
    processes.run.mockResolvedValueOnce({ code: 1, stdout: '', stderr: REFUSED });
    await expect(access.helm(access.own(), ['list', '-A'])).rejects.toThrow(REFUSED);
    processes.run.mockResolvedValueOnce({ code: 1, stdout: '', stderr: REFUSED });
    await expect(access.kubectl('machine-dev2', ['get', 'pods'])).rejects.toThrow(REFUSED);
    await access.apply('machine-dev2', 'kind: Namespace');
    expect(heard).toEqual(['cluster answered', `cluster failed: ${REFUSED}`]);
  });

  it('is checked by asking its API server whether it is ready', async () => {
    const { access, processes } = await door({ serviceAccount: account });
    await ownClusterAnswers(access)();
    expect(processes.run.mock.calls.at(-1)?.[0].args.slice(2)).toEqual(['get', '--raw', '/readyz']);
    processes.run.mockResolvedValueOnce({ code: 1, stdout: '', stderr: REFUSED });
    await expect(ownClusterAnswers(access)()).rejects.toThrow(REFUSED);
  });
});

describe('ClusterAccess: how root\'s own cluster answers', () => {
  const SERVICES = JSON.stringify({ items: [
    { metadata: { namespace: 'traefik', name: 'traefik' }, spec: { type: 'LoadBalancer', ports: [{ nodePort: 32029, protocol: 'TCP' }, { nodePort: 30565, protocol: 'TCP' }] } },
    { metadata: { namespace: 'default', name: 'kubernetes' }, spec: { type: 'ClusterIP', ports: [{ protocol: 'TCP' }] } },
  ] });
  const NOT_READY = '[-]etcd failed: reason withheld\nreadyz check failed';
  const refusedOn = (port: number) => Object.assign(new Error(`connect ECONNREFUSED 127.0.0.1:${port}`), { code: 'ECONNREFUSED' });

  async function rootDoor() {
    const opened = await door({ here: { root: true }, rootKubeconfig: '/var/lib/koala/root.kubeconfig' });
    opened.processes.run.mockImplementation(async (run) => (run.args.includes('/readyz') ? OK : { code: 0, stdout: SERVICES, stderr: '' }));
    return opened;
  }

  it('is checked by its API server saying it is ready and each of its node ports taking a connection on root\'s loopback', async () => {
    const { access, processes } = await rootDoor();
    const asked: string[] = [];
    await rootClusterAnswers(access, async (host, port) => { asked.push(`${host}:${port}`); })();
    expect(processes.run.mock.calls.map(([run]) => run.args.slice(2))).toEqual([['get', '--raw', '/readyz'], ['get', 'services', '--all-namespaces', '-o', 'json']]);
    expect(asked).toEqual(['127.0.0.1:30565', '127.0.0.1:32029']);
  });

  it('is down while its API server is ready and a node port takes no connection, naming each such port, and the check is tried again', async () => {
    const { access } = await rootDoor();
    const failed = await rootClusterAnswers(access, async (_host, port) => { if (port === 32029) throw refusedOn(port); })().catch((err: unknown) => err);
    expect((failed as Error).message).toBe('root\'s node ports take no connection on its loopback yet: traefik/traefik:32029 (connect ECONNREFUSED 127.0.0.1:32029)');
    expect(failureOf(failed).kind).toBe('temporary');
  });

  it('is down when its API server is not ready, and asks none of its node ports', async () => {
    const { access, processes } = await rootDoor();
    processes.run.mockResolvedValueOnce({ code: 1, stdout: '', stderr: NOT_READY });
    const asked: number[] = [];
    await expect(rootClusterAnswers(access, async (_host, port) => { asked.push(port); })()).rejects.toThrow(NOT_READY);
    expect(asked).toEqual([]);
  });

  it('tells its dependency states each time a command on root\'s cluster fails, and never that one answered, since no command shows its node ports', async () => {
    const { heard, dependencies } = hearing();
    const { access, processes } = await door({ here: { root: true }, rootKubeconfig: '/var/lib/koala/root.kubeconfig' });
    access.reportTo(dependencies);
    await access.kubectl(access.own(), ['get', 'pods']);
    processes.run.mockResolvedValueOnce({ code: 1, stdout: '', stderr: 'The connection to the server 127.0.0.1:6443 was refused - did you specify the right host or port?' });
    await expect(access.kubectl(access.own(), ['get', 'pods'])).rejects.toThrow('refused');
    expect(heard).toEqual(['cluster failed: The connection to the server 127.0.0.1:6443 was refused - did you specify the right host or port?']);
  });
});

describe('runnersByRecord: a cluster record\'s kubectl, helm and apply, each by its id', () => {
  it('hands each call to ClusterAccess with the record\'s id and what it was asked', async () => {
    const access = mock<Pick<ClusterAccess, 'kubectl' | 'helm' | 'apply'>>();
    access.kubectl.mockResolvedValue('pods');
    access.helm.mockResolvedValue('[]');
    access.apply.mockResolvedValue('configmap/x created');
    const runners = runnersByRecord(access);
    const record = cluster({});
    expect(await runners.kubectl(record, ['get', 'pods'])).toBe('pods');
    expect(await runners.helm(record, ['list', '-A'])).toBe('[]');
    expect(await runners.apply(record, 'kind: ConfigMap')).toBeUndefined();
    expect(access.kubectl).toHaveBeenCalledWith('machine-dev2', ['get', 'pods']);
    expect(access.helm).toHaveBeenCalledWith('machine-dev2', ['list', '-A']);
    expect(access.apply).toHaveBeenCalledWith('machine-dev2', 'kind: ConfigMap');
  });

  it('fails with ClusterAccess\'s refusal, for a cluster it cannot reach', async () => {
    const { access } = await door({}, [cluster({ status: 'stopped' })]);
    const runners = runnersByRecord(access);
    await expect(runners.kubectl(cluster({}), ['get', 'pods'])).rejects.toThrow('machine-dev2 is stopped until something runs on it');
    await expect(runners.helm(cluster({}), ['list'])).rejects.toThrow('machine-dev2 is stopped until something runs on it');
    await expect(runners.apply(cluster({}), 'kind: ConfigMap')).rejects.toThrow('machine-dev2 is stopped until something runs on it');
  });

  it('runs kubectl and helm on the record\'s kubeconfig through ClusterAccess', async () => {
    const { access, processes, folder } = await door({}, [cluster({ kubeconfigEnc: encryptValue(ADMIN, KEY) })]);
    const runners = runnersByRecord(access);
    await runners.kubectl(cluster({}), ['get', 'pods']);
    await runners.helm(cluster({}), ['list', '-A']);
    expect(processes.run.mock.calls.map(([run]) => [run.command, ...run.args])).toEqual([
      ['/bin/kubectl', '--kubeconfig', join(folder, 'kubeconfig-machine-machine-dev2'), 'get', 'pods'],
      ['/bin/helm', '--kubeconfig', join(folder, 'kubeconfig-machine-machine-dev2'), 'list', '-A'],
    ]);
  });
});
