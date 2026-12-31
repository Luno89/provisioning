import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, inject, it } from 'vitest';
import { startedMachine, type InfrastructureService, type Reach, type SignInBundle } from '../infrastructure/index.js';
import { untilRolledOut } from '../infrastructure/testing/rolled-out.js';
import { testNamespaces } from '../infrastructure/testing/test-namespaces.js';
import { createDatabase, listAt, textAt } from '../platform/index.js';
import { AppCarriesSignInActivity } from './AppSignInActivities.js';
import { SyncConfigActivity, type SyncConfigArgs } from './SyncConfigActivity.js';
import { realClusterSteps } from './testing/real-cluster-steps.js';

const k3s = inject('k3s');
const namespaces = testNamespaces(k3s);
const NAMESPACE = namespaces.name('kept-running');
const DESK: Reach = startedMachine('machine-desk', k3s.admin);
const { access, steps } = realClusterSteps(k3s, 'KeptRunning');
const LOG = path.join(mkdtempSync(path.join(tmpdir(), 'koala-kept-running-')), 'app.log');

const APP = { name: NAMESPACE, namespace: NAMESPACE, deploymentId: 'kept1a2b', deploymentRecordId: NAMESPACE, clusterId: DESK.clusterId, clusterName: 'desk', strategy: 'native', appType: 'wordpress', logFile: LOG, reach: DESK };

const BUNDLE: SignInBundle = {
  secretName: 'app-sign-in',
  secretData: { KOALA_APP_URL: 'https://books.me.example', 'client.json': '{"id":"app-sso-1"}' },
  env: [{ name: 'KOALA_APP_URL', secretKey: 'KOALA_APP_URL' }],
  mounts: [{ secretKey: 'client.json', path: '/etc/koala/client.json', mode: 'mount' }],
  afterReady: [],
};

const secret = JSON.stringify({ apiVersion: 'v1', kind: 'Secret', metadata: { name: BUNDLE.secretName, namespace: NAMESPACE }, stringData: BUNDLE.secretData });

const deployment = (greeting: string): string => JSON.stringify({
  apiVersion: 'apps/v1', kind: 'Deployment', metadata: { name: 'app', namespace: NAMESPACE },
  spec: {
    replicas: 1, strategy: { type: 'Recreate' }, selector: { matchLabels: { app: 'app' } },
    template: {
      metadata: { labels: { app: 'app' } },
      spec: {
        terminationGracePeriodSeconds: 1,
        containers: [{
          name: 'app', image: 'busybox:1.36', command: ['sleep', '2147483647'],
          env: [{ name: 'GREETING', value: greeting }, { name: 'KOALA_APP_URL', valueFrom: { secretKeyRef: { name: BUNDLE.secretName, key: 'KOALA_APP_URL' } } }],
          volumeMounts: [{ name: 'sign-in-0', mountPath: '/etc/koala', readOnly: true }],
        }],
        volumes: [{ name: 'sign-in-0', secret: { secretName: BUNDLE.secretName, items: [{ key: 'client.json', path: 'client.json' }] } }],
      },
    },
  },
});

const setsOfPods = async (): Promise<string[]> => listAt(JSON.parse(await access.kubectl(DESK, ['get', 'replicasets', '-n', NAMESPACE, '-o', 'json'])), 'items')
  .map((set) => textAt(set, 'metadata', 'uid')!);

const synced = async (greeting: string): Promise<number> => {
  const before = await setsOfPods();
  const rolledOut = () => untilRolledOut(access.chartCluster(DESK), NAMESPACE, 'deployment/app');
  const appliedAndRolledOut = async () => {
    const stdout = await access.apply(DESK, deployment(greeting));
    await rolledOut();
    return { stdout, logFile: LOG };
  };
  await SyncConfigActivity({ ...APP, storage: {} } as SyncConfigArgs, { ...steps, infra: { deploy: appliedAndRolledOut } as unknown as InfrastructureService });
  await rolledOut();
  return (await setsOfPods()).filter((uid) => !before.includes(uid)).length;
};

beforeAll(async () => {
  const db = createDatabase(steps.database);
  await db.init();
  await db.infrastructure.saveDeploymentInfo({ id: NAMESPACE, name: NAMESPACE, clusterId: DESK.clusterId, ownerId: 'ann', strategy: 'native', appType: 'wordpress', status: 'running' });
  await db.close();
  await access.kubectl(DESK, ['create', 'namespace', NAMESPACE]);
  await access.apply(DESK, secret);
  await access.apply(DESK, deployment('hello'));
  await untilRolledOut(access.chartCluster(DESK), NAMESPACE, 'deployment/app');
});

afterAll(async () => {
  const db = createDatabase(steps.database);
  await db.init();
  await db.infrastructure.deleteDeployment(NAMESPACE);
  await db.close();
  await namespaces.removeAll();
});

describe('an app running on a real k3s that only one pod of can hold its disk', () => {
  it('is seen to carry its sign-in already, as Kubernetes itself tells it, and not once its address or client changed', async () => {
    const carries = (bundle: SignInBundle) => AppCarriesSignInActivity({ namespace: NAMESPACE, clusterId: DESK.clusterId, reach: DESK, bundle }, { access });
    expect(await carries(BUNDLE)).toBe(true);
    expect(await carries({ ...BUNDLE, secretData: { ...BUNDLE.secretData, KOALA_APP_URL: 'https://moved.me.example' } })).toBe(false);
    expect(await carries({ ...BUNDLE, env: [...BUNDLE.env, { name: 'KOALA_ROLE', value: 'admin' }] })).toBe(false);
    expect(await carries({ ...BUNDLE, secretName: 'not-made' })).toBe(false);
  });

  it('goes away once, never twice, for a change to its settings', async () => {
    expect(await synced('good evening')).toBe(1);
  });

  it('still restarts when applying it changed nothing in its pod, so it reads the settings its Secrets hold', async () => {
    expect(await synced('good evening')).toBe(1);
  });
});
