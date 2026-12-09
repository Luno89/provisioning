import { readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { parse } from 'yaml';
import { afterAll, describe, expect, inject, it } from 'vitest';
import { testNamespaces } from '../testing/test-namespaces.js';
import { clusterAccessOfKubeconfig } from './ClusterAccess.js';
import { SetupCpu } from './SetupCpu.js';
import { untilRolledOut } from '../testing/rolled-out.js';

const REPO = resolve(import.meta.dirname, '../../../../../');
const chartValues = parse(readFileSync(join(REPO, 'charts', 'instance', 'values.yaml'), 'utf8')) as { resources: Record<string, unknown> };
const k3s = inject('k3s');
const { admin } = k3s;
const namespaces = testNamespaces(k3s);
afterAll(() => namespaces.removeAll());

const { access, target } = clusterAccessOfKubeconfig(admin, 'test-k3s');

interface Pod { metadata: { name: string; uid: string }; status: { containerStatuses?: { name: string; restartCount: number; resources?: { limits?: { cpu?: string } } }[] } }

const workerIn = async (namespace: string): Promise<Pod> => {
  const pods = JSON.parse(await access.kubectl(target, ['get', 'pods', '-n', namespace, '-l', 'app.kubernetes.io/component=worker-cluster', '-o', 'json'])) as { items: Pod[] };
  expect(pods.items.length).toBe(1);
  return pods.items[0]!;
};

const aWorker = async (): Promise<string> => {
  const namespace = namespaces.name('setup-cpu');
  await access.kubectl(target, ['create', 'namespace', namespace]);
  await access.apply(target, JSON.stringify({
    apiVersion: 'apps/v1', kind: 'Deployment', metadata: { name: 'koala-worker-cluster', namespace },
    spec: {
      replicas: 1,
      selector: { matchLabels: { 'app.kubernetes.io/component': 'worker-cluster' } },
      template: {
        metadata: { labels: { 'app.kubernetes.io/component': 'worker-cluster' } },
        spec: { containers: [{ name: 'worker-cluster', image: 'rancher/mirrored-pause:3.6', resources: chartValues.resources['worker-cluster'] ?? {} }] },
      },
    },
  }));
  await untilRolledOut((args) => access.kubectl(target, args), namespace, 'deployment/koala-worker-cluster');
  return namespace;
};

describe('the share of the machine a Koala\'s setup gets, on the pinned k3s', () => {
  it('caps the cluster worker in place while apps run, then gives it the whole machine back, never restarting it', async () => {
    const namespace = await aWorker();
    const before = await workerIn(namespace);
    const cpu = new SetupCpu({ access, target, namespace, appsRunning: async () => 2, freeCpu: async () => ({ measuredSeconds: 3600, freeCores: 0.5 }) });

    expect(await cpu.cap()).toMatchObject({ capped: true, cores: 0.5 });
    const capped = await workerIn(namespace);
    expect(capped.metadata.uid).toBe(before.metadata.uid);
    expect(capped.status.containerStatuses?.[0]?.resources?.limits?.cpu).toBe('500m');
    expect(capped.status.containerStatuses?.[0]?.restartCount).toBe(0);

    await cpu.lift();
    const lifted = await workerIn(namespace);
    const node = JSON.parse(await access.kubectl(target, ['get', 'nodes', '-o', 'json'])) as { items: { status: { allocatable: { cpu: string } } }[] };
    expect(lifted.metadata.uid).toBe(before.metadata.uid);
    expect(lifted.status.containerStatuses?.[0]?.resources?.limits?.cpu).toBe(node.items[0]!.status.allocatable.cpu);
    expect(lifted.status.containerStatuses?.[0]?.restartCount).toBe(0);
  });

  it('says so when no cluster worker runs where it looks, rather than call the setup capped', async () => {
    const namespace = namespaces.name('setup-cpu-none');
    await access.kubectl(target, ['create', 'namespace', namespace]);
    const cpu = new SetupCpu({ access, target, namespace, appsRunning: async () => 1, freeCpu: async () => ({ measuredSeconds: 3600, freeCores: 1 }) });
    await expect(cpu.cap()).rejects.toThrow(`no cluster worker runs in ${namespace}`);
  });

  it('leaves the cluster worker as it is while nothing of the person\'s runs', async () => {
    const namespace = await aWorker();
    const cpu = new SetupCpu({ access, target, namespace, appsRunning: async () => 0, freeCpu: async () => { throw new Error('nothing runs, so the machine is not measured'); } });
    expect(await cpu.cap()).toMatchObject({ capped: false });
    expect((await workerIn(namespace)).status.containerStatuses?.[0]?.resources?.limits?.cpu).toBeUndefined();
  });
});
