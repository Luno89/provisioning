import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { PassThrough } from 'node:stream';
import { describe, expect, it, onTestFinished, vi } from 'vitest';
import type { Item, Listed } from '@koala/provision';
import type { Listener, Source } from '@koala/engine-core/until';
import type { Followed, ProcessResult } from '../platform/index.js';
import { followDevKoalaLogs, followKoalaLogs, koalaLogFollows, KOALA_PODS, whyLogsEnded } from './dev-koala-logs.js';

const cluster = vi.hoisted(() => ({
  kubeconfigs: [] as string[],
  listed: [] as string[],
  watched: [] as string[],
  followed: [] as (readonly string[])[],
  pods: [] as unknown[],
  refuses: undefined as string | undefined,
  heardFollow: () => undefined as void,
}));

vi.mock('../infrastructure/index.js', async (actual) => ({
  ...(await actual<typeof import('../infrastructure/index.js')>()),
  clusterAccessOfKubeconfig: (kubeconfig: string, clusterId: string) => {
    cluster.kubeconfigs.push(kubeconfig);
    const never = new Promise<ProcessResult>(() => undefined);
    const target = { clusterId, kind: 'machine' as const, kubeconfig };
    return {
      target,
      access: {
        chartCluster: () => ({
          kubectl: async (args: readonly string[]) => { if (cluster.refuses) throw new Error(cluster.refuses); cluster.listed.push(args.join(' ')); return JSON.stringify({ metadata: { resourceVersion: '7' }, items: cluster.pods }); },
          watch: async (path: string) => { cluster.watched.push(path); return { stop: () => undefined, ended: never.then(({ code, stderr }) => ({ code, stderr })) }; },
          helm: async () => '',
        }),
        follow: async (_target: unknown, args: readonly string[], hear: (chunk: string) => void) => {
          cluster.followed.push(args);
          hear(`[pod/${args[3]}/${args[5]}] up\n`);
          cluster.heardFollow();
          return { pid: undefined, stop: () => undefined, exited: never, ended: never };
        },
      },
    };
  },
}));

const pod = (name: string, phase: string, containers: string[], running: string[] = phase === 'Running' ? containers : [], deleting = false): Item => ({
  kind: 'Pod',
  metadata: { name, namespace: 'nowrinkles', uid: `uid-${name}`, ...(deleting ? { deletionTimestamp: '2026-12-20T10:00:00Z' } : {}) },
  spec: { initContainers: [{ name: 'waits' }], containers: containers.map((container) => ({ name: container })) },
  status: {
    phase,
    initContainerStatuses: [{ name: 'waits', state: { terminated: { exitCode: 0 } } }],
    containerStatuses: containers.map((container) => ({ name: container, state: running.includes(container) ? { running: {} } : { terminated: { exitCode: 1 } } })),
  },
});

const DEV_AFTER_UPGRADES: Item[] = [
  pod('instance-backend-new', 'Running', ['backend', 'edge']),
  pod('instance-backend-old-a', 'Failed', ['backend', 'edge']),
  pod('instance-backend-old-b', 'Failed', ['backend', 'edge']),
  ...['worker-cluster', 'worker-engine', 'worker-host'].flatMap((worker) => [
    pod(`instance-${worker}-new`, 'Running', [worker]),
    pod(`instance-${worker}-old-a`, 'Failed', [worker]),
    pod(`instance-${worker}-old-b`, 'Failed', [worker]),
  ]),
];

const allContainerStreams = (items: Item[]): number => items.reduce((sum, item) => {
  const spec = item['spec'] as { initContainers: unknown[]; containers: unknown[] };
  return sum + spec.initContainers.length + spec.containers.length;
}, 0);

describe('which of your Koala\'s logs dev follows', () => {
  it('follows one stream per running container of a running pod, leaving out the pods an upgrade left behind and their init containers, so never more than kubectl allows', () => {
    expect(allContainerStreams(DEV_AFTER_UPGRADES)).toBe(27);
    expect(koalaLogFollows(DEV_AFTER_UPGRADES)).toEqual([
      { key: 'uid-instance-backend-new/backend', name: 'instance-backend-new/backend', args: ['logs', '-n', 'nowrinkles', 'instance-backend-new', '-c', 'backend', '--prefix', '--tail=100', '-f'] },
      { key: 'uid-instance-backend-new/edge', name: 'instance-backend-new/edge', args: ['logs', '-n', 'nowrinkles', 'instance-backend-new', '-c', 'edge', '--prefix', '--tail=100', '-f'] },
      { key: 'uid-instance-worker-cluster-new/worker-cluster', name: 'instance-worker-cluster-new/worker-cluster', args: ['logs', '-n', 'nowrinkles', 'instance-worker-cluster-new', '-c', 'worker-cluster', '--prefix', '--tail=100', '-f'] },
      { key: 'uid-instance-worker-engine-new/worker-engine', name: 'instance-worker-engine-new/worker-engine', args: ['logs', '-n', 'nowrinkles', 'instance-worker-engine-new', '-c', 'worker-engine', '--prefix', '--tail=100', '-f'] },
      { key: 'uid-instance-worker-host-new/worker-host', name: 'instance-worker-host-new/worker-host', args: ['logs', '-n', 'nowrinkles', 'instance-worker-host-new', '-c', 'worker-host', '--prefix', '--tail=100', '-f'] },
    ]);
  });

  it('leaves out a container that is not running in a running pod, and a pod being deleted', () => {
    expect(koalaLogFollows([
      pod('instance-backend-crashing', 'Running', ['backend', 'edge'], ['edge']),
      pod('instance-worker-host-going', 'Running', ['worker-host'], ['worker-host'], true),
    ]).map((follow) => follow.name)).toEqual(['instance-backend-crashing/edge']);
  });

  it('watches only the Koala\'s own workloads in its namespace', () => {
    expect(KOALA_PODS).toEqual({ kind: 'Pod', path: '/api/v1/namespaces/nowrinkles/pods', labelSelector: 'app.kubernetes.io/part-of=nowrinkles-instance,app.kubernetes.io/component in (backend,worker-host,worker-cluster,worker-engine)' });
  });
});

function fakeFollows() {
  const started: { args: readonly string[]; hear: (chunk: string) => void; end: (result: ProcessResult) => void; stopped: boolean }[] = [];
  const follow = async (args: readonly string[], hear: (chunk: string) => void): Promise<Followed> => {
    let end: (result: ProcessResult) => void = () => undefined;
    const ended = new Promise<ProcessResult>((done) => { end = done; });
    const one = { args, hear, end, stopped: false };
    started.push(one);
    return { pid: undefined, stop: () => { one.stopped = true; }, exited: ended, ended };
  };
  return { started, follow };
}

function fakePods() {
  let listener: Listener<Listed> | undefined;
  let closed = false;
  const source: Source<Listed> = (heard) => { listener = heard; return { close: () => { closed = true; } }; };
  return { source, change: (items: Item[]) => listener!.change({ items }), broke: (why: string) => listener!.broke(why), closed: () => closed };
}

const settle = () => new Promise((done) => setImmediate(done));

function following() {
  const pods = fakePods();
  const follows = fakeFollows();
  const written: string[] = [];
  const ended = followKoalaLogs({ pods: pods.source, follow: follows.follow, write: (text) => written.push(text) });
  return { pods, follows, written, ended };
}

describe('following your Koala\'s logs in dev', () => {
  it('starts one follow per running container, and says each line it hears', async () => {
    const { pods, follows, written } = following();
    pods.change(DEV_AFTER_UPGRADES);
    await settle();
    expect(follows.started.map((one) => one.args[3])).toEqual(['instance-backend-new', 'instance-backend-new', 'instance-worker-cluster-new', 'instance-worker-engine-new', 'instance-worker-host-new']);
    follows.started[0]!.hear('[pod/instance-backend-new/backend] listening\n');
    expect(written).toEqual(['[pod/instance-backend-new/backend] listening\n']);
  });

  it('follows a container again once it is running again after its follow ended, and says once that it ended and why', async () => {
    const { pods, follows, written } = following();
    const backend = [pod('instance-backend-new', 'Running', ['backend'])];
    pods.change(backend);
    await settle();
    pods.change(backend);
    await settle();
    expect(follows.started).toHaveLength(1);
    follows.started[0]!.end({ code: 1, stdout: '', stderr: 'error: container "backend" in pod "instance-backend-new" is terminated\n' });
    await settle();
    expect(written).toEqual(['stopped following instance-backend-new/backend: error: container "backend" in pod "instance-backend-new" is terminated\n']);
    pods.change(backend);
    await settle();
    expect(follows.started).toHaveLength(2);
  });

  it('says why a container\'s follow could not start, and follows it the next time its pod changes', async () => {
    const pods = fakePods();
    const follows = fakeFollows();
    const written: string[] = [];
    let kubectl = false;
    void followKoalaLogs({
      pods: pods.source,
      follow: async (args, hear) => { if (!kubectl) throw new Error('spawn kubectl ENOENT'); return follows.follow(args, hear); },
      write: (text) => written.push(text),
    });
    const backend = [pod('instance-backend-new', 'Running', ['backend'])];
    pods.change(backend);
    await settle();
    expect(written).toEqual(['stopped following instance-backend-new/backend: spawn kubectl ENOENT\n']);
    kubectl = true;
    pods.change(backend);
    await settle();
    expect(follows.started.map((one) => one.args[3])).toEqual(['instance-backend-new']);
  });

  it('stops a follow whose container is no longer running', async () => {
    const { pods, follows } = following();
    pods.change([pod('instance-backend-old', 'Running', ['backend'])]);
    await settle();
    pods.change([pod('instance-backend-old', 'Running', ['backend'], [], true), pod('instance-backend-new', 'Running', ['backend'])]);
    await settle();
    expect(follows.started.map((one) => [one.args[3], one.stopped])).toEqual([['instance-backend-old', true], ['instance-backend-new', false]]);
  });

  it('as npm run dev runs it, reads the kubeconfig it is given, lists and watches the Koala\'s pods, and writes each running container\'s lines to the terminal', async () => {
    const folder = mkdtempSync(join(tmpdir(), 'dev-koala-logs-'));
    const kubeconfig = join(folder, 'k3s.yaml');
    writeFileSync(kubeconfig, 'apiVersion: v1\nkind: Config\n');
    cluster.pods = DEV_AFTER_UPGRADES;
    const out = new PassThrough();
    const heard: string[] = [];
    out.on('data', (chunk: Buffer) => heard.push(chunk.toString()));
    const fifth = new Promise<void>((done) => { cluster.heardFollow = () => { if (cluster.followed.length === 5) done(); }; });
    void followDevKoalaLogs(kubeconfig, out);
    await fifth;
    expect(cluster.followed).toHaveLength(5);
    expect(cluster.kubeconfigs).toEqual(['apiVersion: v1\nkind: Config\n']);
    expect(cluster.listed[0]).toContain('--raw=/api/v1/namespaces/nowrinkles/pods?labelSelector=');
    expect(cluster.followed.map((args) => `${args[3]}/${args[5]}`)).toEqual(koalaLogFollows(DEV_AFTER_UPGRADES).map((follow) => follow.name));
    expect(heard.join('')).toContain('[pod/instance-backend-new/edge] up\n');
  });

  it('tells whoever runs npm run dev why your Koala\'s logs stopped: no kubeconfig given, one that cannot be read, or a k3s that refuses', async () => {
    const out = new PassThrough();
    const folder = mkdtempSync(join(tmpdir(), 'dev-koala-logs-'));
    expect(await whyLogsEnded([], out)).toBe('dev-koala-logs needs the kubeconfig of the k3s your Koala runs on');
    expect(await whyLogsEnded([join(folder, 'missing.yaml')], out)).toMatch(/^your Koala's logs could not be followed: ENOENT: no such file or directory, open '.*missing\.yaml'$/);

    const kubeconfig = join(folder, 'k3s.yaml');
    writeFileSync(kubeconfig, 'apiVersion: v1\nkind: Config\n');
    cluster.refuses = 'Error from server (Forbidden): pods is forbidden: User "person" cannot list resource "pods"';
    onTestFinished(() => { cluster.refuses = undefined; });
    expect(await whyLogsEnded([kubeconfig], out)).toMatch(/^your Koala's pods could not be watched: .*pods is forbidden/);
  });

  it('ends naming why when your Koala\'s pods can no longer be watched, stopping every follow', async () => {
    const { pods, follows, ended } = following();
    pods.change([pod('instance-backend-new', 'Running', ['backend'])]);
    await settle();
    pods.broke('pods is forbidden: User "person" cannot watch resource "pods"');
    await expect(ended).resolves.toBe('your Koala\'s pods could not be watched: pods is forbidden: User "person" cannot watch resource "pods"');
    expect(follows.started[0]!.stopped).toBe(true);
    expect(pods.closed()).toBe(true);
  });
});
