import { resolve } from 'node:path';
import { afterAll, describe, expect, inject, it } from 'vitest';
import { parseAllDocuments } from 'yaml';
import { waiting, waitUntil } from '@koala/provision';
import { clusterAccessOfKubeconfig } from '../../infrastructure/index.js';
import { testNamespaces } from '../../infrastructure/testing/test-namespaces.js';
import { sharedK3sEnded, untilRolledOut } from '../../infrastructure/testing/rolled-out.js';

const REPO = resolve(import.meta.dirname, '../../../../..');
const CHART = resolve(REPO, 'charts/instance');
const k3s = inject('k3s');
const namespaces = testNamespaces(k3s);
const STORES = namespaces.name('stores');
const ADOPT = namespaces.name('adopt');
const { access, target } = clusterAccessOfKubeconfig(k3s.admin, 'shared-k3s');
const SETTINGS = ['--set', 'instance.id=i', '--set', 'instance.ownerId=o', '--set', 'instance.rootUrl=https://app.example.com', '--set', 'instance.rootPublicKeys=PEM', '--set', 'instance.registrationCode=c', '--set', 'publicUrl=https://luno.example.com', '--set', 'storage.total=1Gi'];
const renderedIn = async (namespace: string): Promise<unknown[]> => parseAllDocuments(await access.helm(target, ['template', 'luno', CHART, '--namespace', namespace, '--dry-run=server', ...SETTINGS])).map((doc) => doc.toJSON() as unknown);

afterAll(async () => { await namespaces.removeAll(); });

interface Doc { kind: string; metadata: { name: string; labels?: Record<string, string> }; data?: Record<string, string> }

describe('the instance chart\'s MinIO on a real cluster', () => {
  it('comes up ready on the shared volume, answers the instance\'s own pods only, and keeps its keys when the chart is rendered again', async () => {
    const namespace = STORES;
    const kubectl = (...args: string[]): Promise<string> => access.kubectl(target, ['-n', namespace, ...args]);
    const rendered = async (): Promise<Doc[]> => (await renderedIn(namespace) as Doc[]).filter((doc) => doc?.kind);
    const wanted = (docs: Doc[]) => docs.filter((doc) => (doc.kind === 'PersistentVolumeClaim' && doc.metadata.name === 'luno-data')
      || (doc.kind === 'Secret' && doc.metadata.name === 'luno-keys')
      || (['Service', 'StatefulSet'].includes(doc.kind) && doc.metadata.name === 'luno-minio')
      || (doc.kind === 'NetworkPolicy' && doc.metadata.name === 'luno-stores'));
    await access.kubectl(target, ['create', 'namespace', namespace]);
    const first = wanted(await rendered());
    expect(first.map((doc) => `${doc.kind}/${doc.metadata.name}`).sort()).toEqual(['NetworkPolicy/luno-stores', 'PersistentVolumeClaim/luno-data', 'Secret/luno-keys', 'Service/luno-minio', 'StatefulSet/luno-minio']);
    await access.apply(target, JSON.stringify({ apiVersion: 'v1', kind: 'List', items: first.map((doc) => ({ ...doc, metadata: { ...doc.metadata, namespace } })) }));
    await untilRolledOut((args) => access.kubectl(target, args), namespace, 'statefulset/luno-minio');

    const knock = async (name: string, labels: Record<string, string>, script: string): Promise<string> => {
      await kubectl('run', name, '--image=busybox:1.37', '--restart=Never', `--labels=${Object.entries(labels).map(([key, value]) => `${key}=${value}`).join(',')}`, '--command', '--', 'sh', '-c', script);
      await waitUntil(`pod/${name} in ${namespace} to finish`, async () => {
        const phase = (await kubectl('get', `pod/${name}`, '-o', 'jsonpath={.status.phase}')).trim();
        if (phase === 'Failed') throw new Error(`pod/${name} failed: ${await kubectl('logs', name)}`);
        return phase === 'Succeeded' ? true : waiting(`it is ${phase || 'not scheduled'}`);
      }, sharedK3sEnded);
      return (await kubectl('logs', name)).trim().split('\n').at(-1)!;
    };
    const reaches = 'wget -q -T 5 -O /dev/null http://luno-minio:9000/minio/health/live 2>/dev/null';
    expect(await knock('own', { 'app.kubernetes.io/part-of': 'nowrinkles-instance', 'app.kubernetes.io/instance': 'luno' }, `until ${reaches}; do sleep 1; done; echo reached`)).toBe('reached');
    expect(await knock('stranger', { app: 'shop' }, `${reaches} && echo reached || echo refused`)).toBe('refused');

    const keysOf = (docs: Doc[]) => docs.find((doc) => doc.kind === 'Secret' && doc.metadata.name === 'luno-keys')!.data!;
    const again = keysOf(await rendered());
    expect(again.MINIO_ROOT_USER).toBe(keysOf(first).MINIO_ROOT_USER);
    expect(again.MINIO_ROOT_PASSWORD).toBe(keysOf(first).MINIO_ROOT_PASSWORD);
    const volume = (await rendered()).find((doc) => doc.kind === 'PersistentVolumeClaim') as Doc & { spec: { resources: { requests: { storage: string } } } };
    expect(volume.spec.resources.requests.storage).toBe('1Gi');
  });

  it('renders the one-time hook that brings an older instance\'s Mongo and Postgres onto the shared volume only while their old StatefulSets are there', async () => {
    const namespace = ADOPT;
    const hook = async () => (await renderedIn(namespace) as Array<Doc & { spec?: { template: { spec: { volumes: unknown[]; containers: Array<{ args: string[] }> } } } }>)
      .find((doc) => doc?.kind === 'Job' && doc.metadata.name === 'luno-adopt-stores');
    await access.kubectl(target, ['create', 'namespace', namespace]);
    expect(await hook()).toBeUndefined();
    const old = (name: string) => ({ apiVersion: 'apps/v1', kind: 'StatefulSet', metadata: { name, namespace }, spec: { serviceName: name, replicas: 0, selector: { matchLabels: { old: name } }, template: { metadata: { labels: { old: name } }, spec: { containers: [{ name: 'x', image: 'busybox:1.37' }] } } } });
    await access.apply(target, JSON.stringify({ apiVersion: 'v1', kind: 'List', items: [old('luno-mongo'), old('luno-temporal-db')] }));
    const job = await hook();
    expect(job?.spec?.template.spec.volumes).toEqual([
      { name: 'stores', persistentVolumeClaim: { claimName: 'luno-data' } },
      { name: 'old-mongo', persistentVolumeClaim: { claimName: 'data-luno-mongo-0' } },
      { name: 'old-temporal-db', persistentVolumeClaim: { claimName: 'data-luno-temporal-db-0' } },
    ]);
    const script = job!.spec!.template.spec.containers[0]!.args[0]!;
    expect(script).toContain('adopt luno-mongo /old/mongo mongo');
    expect(script).toContain('adopt luno-temporal-db /old/temporal-db temporal-db');
  });
});
