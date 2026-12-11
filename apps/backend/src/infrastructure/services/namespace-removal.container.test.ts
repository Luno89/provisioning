import { mkdtempSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { afterAll, describe, expect, inject, it } from 'vitest';
import { testDatabase } from '../../platform/lib/test-database.js';
import { encryptValue, nodeProcesses, nodeStreams, type ClusterMetadata } from '../../platform/index.js';
import { removalHoldOf, removeNamespace } from '../lib/app-namespace.js';
import { ClusterAccess } from './ClusterAccess.js';
import { testNamespaces } from '../testing/test-namespaces.js';
import { untilListed } from '../testing/rolled-out.js';
import { KUBE_TOOLS } from '@koala/provision';

const k3s = inject('k3s');
const KEY = 'namespace-key' as never;
const CLUSTER = 'machine-namespaces';
const namespaces = testNamespaces(k3s);
const LEAVING = namespaces.name('leaving-1a2b3c');
const HELD = namespaces.name('held-4d5e6f');

let letGo: (() => Promise<void>) | undefined;

afterAll(async () => {
  await letGo?.();
  await namespaces.removeAll();
});

async function onK3s() {
  const db = await testDatabase();
  await db.infrastructure.saveCluster({ id: CLUSTER, name: CLUSTER, provider: 'machine', machineId: 'namespaces', status: 'healthy', ownerId: 'bo', createdAt: 't', kubeconfigEnc: encryptValue(k3s.admin, KEY) } as ClusterMetadata);
  const access = new ClusterAccess({ clusters: db.infrastructure, here: { koalaMachineId: 'elsewhere', root: false }, folder: mkdtempSync(join(tmpdir(), 'koala-namespaces-')), processes: nodeProcesses, streams: nodeStreams, tools: KUBE_TOOLS, dataKey: KEY });
  return { access, kubectl: (...args: string[]) => access.kubectl(CLUSTER, args), remove: (namespace: string) => removeNamespace((args) => access.kubectl(CLUSTER, args), namespace) };
}

describe('removing an app\'s namespace on a real cluster', () => {
  it('returns once the namespace and everything in it are gone', async () => {
    const { kubectl, remove } = await onK3s();
    await kubectl('create', 'namespace', LEAVING);
    await kubectl('create', 'configmap', 'settings', '-n', LEAVING, '--from-literal=a=b');
    await remove(LEAVING);
    expect(await kubectl('get', 'namespace', LEAVING, '--ignore-not-found', '-o', 'name')).toBe('');
  });

  it('waits on a finalizer holding the namespace without clearing it, says what holds it, and ends once its controller lets go', async () => {
    const { access, kubectl, remove } = await onK3s();
    await kubectl('create', 'namespace', HELD);
    letGo = async () => {
      if ((await kubectl('get', 'configmap', 'held', '-n', HELD, '--ignore-not-found', '-o', 'name')).trim()) await kubectl('patch', 'configmap', 'held', '-n', HELD, '--type=merge', '-p', '{"metadata":{"finalizers":null}}');
    };
    await access.apply(CLUSTER, `apiVersion: v1\nkind: ConfigMap\nmetadata:\n  name: held\n  namespace: ${HELD}\n  finalizers: [koala.test/hold]\n`);
    let ended = false;
    const waiting = remove(HELD).then(() => { ended = true; });

    const hold = await untilListed(access.chartCluster(CLUSTER), `${HELD} to be held by its finalizer`, [{ kind: 'Namespace', path: '/api/v1/namespaces' }], (listed) => {
      const namespace = listed.items.find((item) => item.metadata?.name === HELD);
      if (!namespace) return { hopeless: `${HELD} is gone, though its finalizer was never cleared` };
      const found = removalHoldOf(namespace);
      return found?.includes('koala.test/hold') ? { done: found } : { waiting: `not held yet: ${found}` };
    });
    expect(hold).toMatch(/^it is being removed, and Kubernetes is waiting on: .*koala\.test\/hold/);
    expect(ended).toBe(false);
    expect(await kubectl('get', 'configmap', 'held', '-n', HELD, '-o', 'jsonpath={.metadata.finalizers}')).toContain('koala.test/hold');

    await letGo();
    await waiting;
    expect(await kubectl('get', 'namespace', HELD, '--ignore-not-found', '-o', 'name')).toBe('');
  });
});
