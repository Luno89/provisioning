import { mkdtempSync, readFileSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { PassThrough, Readable } from 'node:stream';
import { describe, expect, it, vi } from 'vitest';
import type { Processes, Streams } from '@koala/engine-core/processes';
import { ClusterCommandFailed, kube, kubectlAt, writtenKubeconfig, type KubeAt, type KubeDeps } from './kube.js';

const OK = { code: 0, stdout: 'ok', stderr: '' };
const tools = { kubectl: '/bin/kubectl', helm: '/bin/helm' };
const AT: KubeAt = { clusterId: 'machine-dev2', kubeconfig: '/run/kubeconfig-machine-machine-dev2' };

function runner(overrides: Partial<KubeDeps> = {}) {
  const processes = { run: vi.fn<Processes['run']>().mockResolvedValue(OK) };
  const streams = { pipe: vi.fn<Streams['pipe']>(), follow: vi.fn<Streams['follow']>(), start: vi.fn<Streams['start']>() };
  return { kube: kube({ processes, streams, tools, ...overrides }), processes, streams };
}

describe('kube: running kubectl and helm with a kubeconfig', () => {
  it('runs kubectl with the kubeconfig it was given, and what to feed it', async () => {
    const { kube, processes } = runner();
    expect(await kube.kubectl(AT, ['get', 'pods'], 'x')).toBe('ok');
    expect(processes.run).toHaveBeenCalledWith({ command: tools.kubectl, args: ['--kubeconfig', AT.kubeconfig, 'get', 'pods'], input: 'x' });
  });

  it('reads a chart from the repository standing in for every one when CHART_SOURCES is set, and from the pinned one otherwise', async () => {
    const args = ['upgrade', '--install', 'kps', 'kube-prometheus-stack', '--repo', 'https://prometheus-community.github.io/helm-charts', '--version', '91.7.0'];
    const pinned = runner();
    await pinned.kube.helm(AT, args);
    expect(pinned.processes.run).toHaveBeenCalledWith({ command: tools.helm, args: ['--kubeconfig', AT.kubeconfig, ...args], input: undefined });
    const stood = runner({ chartSources: 'http://127.0.0.1:4100' });
    await stood.kube.helm(AT, args);
    expect(stood.processes.run).toHaveBeenCalledWith({ command: tools.helm, args: ['--kubeconfig', AT.kubeconfig, 'upgrade', '--install', 'kps', 'kube-prometheus-stack', '--repo', 'http://127.0.0.1:4100/prometheus-community.github.io/helm-charts', '--version', '91.7.0'], input: undefined });
  });

  it('applies a manifest once more only when it lost a race to create the same thing', async () => {
    const { kube, processes } = runner();
    processes.run.mockResolvedValueOnce({ code: 1, stdout: '', stderr: 'Error from server (AlreadyExists): error when creating "STDIN": namespaces "shop" already exists' }).mockResolvedValueOnce(OK);
    expect(await kube.apply(AT, 'kind: Namespace')).toBe('ok');
    expect(processes.run).toHaveBeenCalledTimes(2);
    processes.run.mockResolvedValue({ code: 1, stdout: '', stderr: 'error: error validating "STDIN"' });
    await expect(kube.apply(AT, 'kind: Nonsense')).rejects.toThrow('error validating');
  });

  it('applies on the server side, taking over what others own, when asked', async () => {
    const { kube, processes } = runner();
    await kube.apply(AT, 'kind: Namespace', { serverSide: true });
    expect(processes.run).toHaveBeenCalledWith({ command: tools.kubectl, args: ['--kubeconfig', AT.kubeconfig, 'apply', '--server-side', '--force-conflicts', '-f', '-'], input: 'kind: Namespace' });
  });

  it('pipes a stream into kubectl and follows its output, each with the same kubeconfig', async () => {
    const { kube, streams } = runner();
    streams.pipe.mockResolvedValue({ code: 0, stdout: 'restored', stderr: '' });
    const input = Readable.from(['dump']);
    expect(await kube.pipe(AT, ['exec', '-i', 'db', '--', 'psql'], input)).toBe('restored');
    expect(streams.pipe).toHaveBeenCalledWith({ command: tools.kubectl, args: ['--kubeconfig', AT.kubeconfig, 'exec', '-i', 'db', '--', 'psql'], input: undefined }, input);
    streams.pipe.mockResolvedValue({ code: 1, stdout: '', stderr: 'pod db not found' });
    await expect(kube.pipe(AT, ['exec'], Readable.from(['x']))).rejects.toThrow('pod db not found');
    const seen: string[] = [];
    streams.follow.mockImplementation((_run, onOutput) => { onOutput('line'); return { pid: undefined, stop: () => {}, exited: Promise.resolve(OK), ended: Promise.resolve(OK) }; });
    await kube.follow(AT, ['logs', '-f', 'app'], (chunk) => seen.push(chunk));
    expect(seen).toEqual(['line']);
  });

  it('passes on what kubectl said when a command fails, and nothing of the command line or where its kubeconfig is', async () => {
    const { kube, processes } = runner();
    processes.run.mockResolvedValue({ code: 1, stdout: '', stderr: 'Error from server (NotFound): namespaces "shop" not found\n' });
    const failed = kube.kubectl(AT, ['get', 'ns', 'shop']);
    await expect(failed).rejects.toMatchObject({ name: 'ClusterCommandFailed', clusterId: 'machine-dev2', message: 'Error from server (NotFound): namespaces "shop" not found' });
    processes.run.mockResolvedValue({ code: 137, stdout: '', stderr: '' });
    await expect(kube.helm(AT, ['--namespace', 'shop', 'status', 'shop'])).rejects.toThrow('helm on machine-dev2 exited 137');
  });

  it('tells whoever listens each time a cluster answers a command or fails one, with what kubectl said', async () => {
    const answered = vi.fn<NonNullable<KubeDeps['answered']>>();
    const { kube, processes } = runner({ answered });
    await kube.kubectl(AT, ['get', 'pods']);
    processes.run.mockResolvedValueOnce({ code: 1, stdout: '', stderr: 'The connection to the server was refused\n' });
    await expect(kube.kubectl(AT, ['get', 'pods'])).rejects.toThrow('The connection to the server was refused');
    expect(answered).toHaveBeenNthCalledWith(1, 'machine-dev2', { ok: true });
    const [clusterId, outcome] = answered.mock.calls[1]!;
    expect(clusterId).toBe('machine-dev2');
    expect(outcome.ok).toBe(false);
    expect(!outcome.ok && outcome.error).toBeInstanceOf(ClusterCommandFailed);
    expect(!outcome.ok && outcome.error.message).toBe('The connection to the server was refused');
  });
});

describe('kube: the cluster a chart is applied to', () => {
  it('runs helm and kubectl on the kubeconfig it was given', async () => {
    const { kube, processes } = runner();
    const cluster = kube.chartCluster(AT);
    expect(await cluster.helm(['status', 'luno', '-n', 'nowrinkles'])).toBe('ok');
    expect(await cluster.kubectl(['get', 'jobs', '-n', 'nowrinkles'])).toBe('ok');
    expect(processes.run.mock.calls.map(([run]) => run)).toEqual([
      { command: tools.helm, args: ['--kubeconfig', AT.kubeconfig, 'status', 'luno', '-n', 'nowrinkles'], input: undefined },
      { command: tools.kubectl, args: ['--kubeconfig', AT.kubeconfig, 'get', 'jobs', '-n', 'nowrinkles'], input: undefined },
    ]);
  });

  it('watches a path of the API server, handing on what it hears and how it ended', async () => {
    const { kube, streams } = runner();
    const stop = vi.fn();
    streams.follow.mockImplementation((_run, onOutput) => { onOutput('{"type":"ADDED"}'); return { pid: undefined, stop, exited: Promise.resolve({ code: 1 }), ended: Promise.resolve({ code: 1, stdout: 'x', stderr: 'gone' }) }; });
    const heard: string[] = [];
    const watch = await kube.watch(AT, '/api/v1/pods?watch=1', (chunk) => heard.push(chunk));
    expect(streams.follow).toHaveBeenCalledWith({ command: tools.kubectl, args: ['--kubeconfig', AT.kubeconfig, 'get', '--raw=/api/v1/pods?watch=1'], input: undefined }, expect.any(Function));
    expect(heard).toEqual(['{"type":"ADDED"}']);
    expect(await watch.ended).toEqual({ code: 1, stderr: 'gone' });
    watch.stop();
    expect(stop).toHaveBeenCalled();
  });

  it('watches the API server of the cluster the chart is applied to, on its kubeconfig', async () => {
    const { kube, streams } = runner();
    streams.follow.mockImplementation((_run, onOutput) => { onOutput('{"type":"MODIFIED"}'); return { pid: undefined, stop: vi.fn(), exited: Promise.resolve({ code: 0 }), ended: Promise.resolve({ code: 0, stdout: '', stderr: '' }) }; });
    const heard: string[] = [];
    const watch = await kube.chartCluster(AT).watch('/apis/batch/v1/namespaces/nowrinkles/jobs?watch=1', (chunk) => heard.push(chunk));
    expect(streams.follow).toHaveBeenCalledWith({ command: tools.kubectl, args: ['--kubeconfig', AT.kubeconfig, 'get', '--raw=/apis/batch/v1/namespaces/nowrinkles/jobs?watch=1'], input: undefined }, expect.any(Function));
    expect(heard).toEqual(['{"type":"MODIFIED"}']);
    expect(await watch.ended).toEqual({ code: 0, stderr: '' });
  });

  it('is a plain kubectl on one kubeconfig for whatever takes only arguments', async () => {
    const { kube, processes } = runner();
    expect(await kubectlAt(kube, AT)(['get', 'nodes'])).toBe('ok');
    expect(processes.run).toHaveBeenCalledWith({ command: tools.kubectl, args: ['--kubeconfig', AT.kubeconfig, 'get', 'nodes'], input: undefined });
  });
});

describe('kube: a kubectl it starts and leaves running', () => {
  it('starts kubectl with the kubeconfig and hands back what it started, with what to feed it and where its output goes', async () => {
    const { kube, streams } = runner();
    const ended = Promise.resolve({ code: 3, stdout: '', stderr: 'no such pod' });
    const started = { pid: undefined, stop: () => undefined, exited: ended, ended };
    streams.start.mockReturnValue(started);
    const output = new PassThrough();
    const io = { input: 'hello', output };
    expect(await kube.start(AT, ['exec', '-i', 'pod', '--', 'cat'], io)).toBe(started);
    expect(streams.start).toHaveBeenCalledWith({ command: tools.kubectl, args: ['--kubeconfig', AT.kubeconfig, 'exec', '-i', 'pod', '--', 'cat'], input: undefined }, io);
    expect((await started.ended).code).toBe(3);
  });
});

describe('kube: packaging a chart, the one helm call that reaches no cluster', () => {
  it('runs helm package on the chart into the folder it is given, with no kubeconfig', async () => {
    const { kube, processes } = runner();
    await kube.packageChart('/repo/charts/instance', '/out');
    expect(processes.run).toHaveBeenCalledWith({ command: tools.helm, args: ['package', '/repo/charts/instance', '-d', '/out'] });
  });

  it('fails with what helm said when it cannot package the chart', async () => {
    const { kube, processes } = runner();
    processes.run.mockResolvedValue({ code: 1, stdout: '', stderr: 'Error: Chart.yaml file is missing' });
    await expect(kube.packageChart('/repo/charts/instance', '/out')).rejects.toThrow('Error: Chart.yaml file is missing');
  });

  it('indexes a folder of packaged charts as a repository served at the address it is given', async () => {
    const { kube, processes } = runner();
    await kube.indexCharts('/served/charts', 'http://127.0.0.1:4100/charts');
    expect(processes.run).toHaveBeenCalledWith({ command: tools.helm, args: ['repo', 'index', '/served/charts', '--url', 'http://127.0.0.1:4100/charts'] });
    processes.run.mockResolvedValue({ code: 1, stdout: '', stderr: 'Error: no such directory' });
    await expect(kube.indexCharts('/gone', 'http://127.0.0.1:4100')).rejects.toThrow('Error: no such directory');
  });
});

describe('kube: rendering a chart, which reaches no cluster', () => {
  it('runs helm template with what it is given, no kubeconfig, and hands back the manifests', async () => {
    const { kube, processes } = runner();
    processes.run.mockResolvedValue({ code: 0, stdout: 'kind: Deployment\n', stderr: '' });
    expect(await kube.renderChart(['koala', '/repo/charts/instance', '--values', '/v.yaml'])).toBe('kind: Deployment\n');
    expect(processes.run).toHaveBeenCalledWith({ command: tools.helm, args: ['template', 'koala', '/repo/charts/instance', '--values', '/v.yaml'] });
  });

  it('feeds helm template the values it is given on its input', async () => {
    const { kube, processes } = runner();
    processes.run.mockResolvedValue({ code: 0, stdout: 'kind: StatefulSet\n', stderr: '' });
    expect(await kube.renderChart(['loki', 'loki', '--repo', 'https://grafana.github.io/helm-charts'], '{"a":1}')).toBe('kind: StatefulSet\n');
    expect(processes.run).toHaveBeenCalledWith({ command: tools.helm, args: ['template', 'loki', 'loki', '--repo', 'https://grafana.github.io/helm-charts', '--values', '-'], input: '{"a":1}' });
  });

  it('fails with what helm said, or names the chart when helm said nothing', async () => {
    const { kube, processes } = runner();
    processes.run.mockResolvedValueOnce({ code: 1, stdout: '', stderr: 'Error: values don\'t meet the specifications of the schema\n' });
    await expect(kube.renderChart(['koala', '/repo/charts/instance'])).rejects.toThrow('Error: values don\'t meet the specifications of the schema');
    processes.run.mockResolvedValueOnce({ code: 2, stdout: '', stderr: '' });
    await expect(kube.renderChart(['koala', '/repo/charts/instance'])).rejects.toThrow('helm template of /repo/charts/instance exited 2');
  });
});

describe('writtenKubeconfig: a kubeconfig kept as a file', () => {
  it('is written under its name where only its owner reads it', async () => {
    const folder = mkdtempSync(join(tmpdir(), 'koala-kube-'));
    const where = await writtenKubeconfig(folder, 'machine-machine-dev2', 'apiVersion: v1\nkind: Config\n');
    expect(where).toBe(join(folder, 'kubeconfig-machine-machine-dev2'));
    expect(readFileSync(where, 'utf8')).toBe('apiVersion: v1\nkind: Config\n');
    expect(statSync(where).mode & 0o777).toBe(0o600);
  });
});
