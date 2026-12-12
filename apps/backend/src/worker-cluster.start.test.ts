import { generateKeyPairSync } from 'node:crypto';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { clusterWorkerSettingsFrom } from './platform/index.js';
import { memoryDatabase } from './platform/testing/memory-database.js';
import { testIdentityKey, testKeyEnv } from './platform/testing/keys.js';
import express from 'express';
import { http, interceptHttp } from '@koala/engine-core/testing/http';
import { serveInProcess } from './instances/testing/serve-in-process.js';
import { rootSignInWorld, type Served } from './instances/testing/root-sign-in-behaviour.js';
import { InstanceReach } from './instances/services/InstanceReach.js';
import { instancesRouter } from './instances/routes/instances.js';

const world = vi.hoisted(() => ({
  runs: [] as Array<{ command: string; args: readonly string[] }>,
  answer: { code: 0, stdout: 'ok', stderr: '' },
  heard: [] as string[],
  checks: new Map<string, () => Promise<void>>(),
  activities: [] as string[],
  served: {} as Record<string, (args: unknown) => Promise<unknown>>,
}));

vi.mock('./platform/index.js', async (actual) => ({
  ...(await actual<typeof import('./platform/index.js')>()),
  nodeProcesses: { run: async (run: { command: string; args: readonly string[] }) => { world.runs.push(run); return world.answer; } },
}));

vi.mock('@koala/engine-core/telemetry-sdk', async (actual) => ({
  ...(await actual<typeof import('@koala/engine-core/telemetry-sdk')>()),
  startTelemetry: () => ({ exportTo: () => undefined }),
}));

vi.mock('./worker-program.js', async (actual) => ({
  ...(await actual<typeof import('./worker-program.js')>()),
  connectedWorker: async () => ({
    db: memoryDatabase(),
    dependencies: {
      checkWith: (name: string, check: () => Promise<void>) => { world.checks.set(name, check); },
      answered: (name: string) => { world.heard.push(`${name} answered`); },
      failed: (name: string, err: Error) => { world.heard.push(`${name} failed: ${err.message}`); return err; },
      start: async () => undefined,
    },
  }),
}));

vi.mock('./worker-interceptors.js', () => ({
  backendWorkerOnceTemporalAnswers: async (_settings: unknown, _tag: unknown, options: { activities: Record<string, (args: unknown) => Promise<unknown>> }) => {
    world.activities = Object.keys(options.activities).sort();
    world.served = options.activities;
    return { options };
  },
}));

const { startClusterWorker } = await import('./worker-cluster.js');

const REFUSED = 'The connection to the server 10.43.0.1:443 was refused - did you specify the right host or port?';

function instanceSettings(given: Record<string, string> = {}) {
  const folder = mkdtempSync(join(tmpdir(), 'koala-worker-cluster-'));
  writeFileSync(join(folder, 'ca.crt'), 'a CA');
  return clusterWorkerSettingsFrom({
    NODE_ENV: 'development', ...testKeyEnv('worker-cluster-start'), ROLE: 'instance', MONGO_URI: 'mongodb://127.0.0.1:1/koala',
    TEMPORAL_CONNECTION_ADDRESS: '127.0.0.1:1', TEMPORAL_NAMESPACE: 'default', TEMPORAL_TLS_CA: join(folder, 'ca.crt'), DATA_DIR: folder,
    HEALTH_PORT: '0', TEMPORAL_METRICS_PORT: '0', TERRAFORM_STATE: 'local', REGISTRY_PULL_HOST: '127.0.0.1:1',
    GITEA_URL: 'http://127.0.0.1:1', GITEA_REACHES_KOALA_AT: 'http://127.0.0.1:1', INFISICAL_URL: 'http://127.0.0.1:1',
    INSTANCE_ID: 'inst-1', INSTANCE_OWNER_ID: 'owner-1', ROOT_URL: 'http://127.0.0.1:1', ROOT_PUBLIC_KEYS: Buffer.from(String(generateKeyPairSync('ed25519').publicKey.export({ type: 'spki', format: 'pem' }))).toString('base64'), POD_NAMESPACE: 'nowrinkles',
    CRAWL4AI_API_TOKEN: 'crawlToken40', QDRANT_API_KEY: 'qdrantKey40', KOALA_RELEASE_REVISION: '1', INSTANCE_CLIENT_KEY: testIdentityKey(), INSTANCE_REGISTRATION_TOKEN: 'code',
    POD_NAME: 'luno-worker-cluster-7d9f-abcde', INSTANCE_MACHINE_ID: 'desk', KUBERNETES_SERVICE_HOST: '10.43.0.1', KUBERNETES_SERVICE_PORT: '443', PUBLIC_URL: 'https://luno.koala.dev',
    ...given,
  });
}

afterEach(() => {
  world.runs = [];
  world.heard = [];
  world.checks.clear();
  world.answer = { code: 0, stdout: 'ok', stderr: '' };
});

describe('the cluster worker as it starts', () => {
  it('checks its own cluster by asking its API server whether it is ready, and its dependency states hear each answer', async () => {
    await startClusterWorker(instanceSettings());
    const check = world.checks.get('cluster');
    expect(check).toBeDefined();
    await check!();
    expect(world.runs.at(-1)?.args.slice(2)).toEqual(['get', '--raw', '/readyz']);
    world.answer = { code: 1, stdout: '', stderr: REFUSED };
    await expect(check!()).rejects.toThrow(REFUSED);
    expect(world.heard).toEqual(['cluster answered', `cluster failed: ${REFUSED}`]);
  });

  it('serves every cluster activity and the work being deleted waits on', async () => {
    await startClusterWorker(instanceSettings());
    expect(world.activities).toEqual(['ApplyAppSignInActivity', 'AwaitMachineRemovedActivity', 'AwaitProjectWorkActivity', 'CheckWorkloadActivity', 'DeployAppActivity', 'DestroyAppActivity', 'DownloadModelActivity', 'EnsureAppSignInActivity', 'ProvisionPieceActivity', 'PushOpenWebUiSettingsActivity', 'ResizeDiskActivity', 'RestartWorkerActivity', 'RevokeAppClientsActivity', 'RunPipelineActivity', 'SyncConfigActivity', 'VerifyGpuRuntimeActivity']);
  });
});

describe('the cluster worker removing an app', () => {
  const root = rootSignInWorld<Served>({
    databases: { root: async () => memoryDatabase(), instance: async () => memoryDatabase() },
    serve: async (name) => ({ url: `http://127.0.0.1:${name === 'root' ? 4101 : 4102}`, app: express() }),
    reach: () => new InstanceReach({ open: true }),
    alias: () => 'http://localhost:4101',
    revokedAt: () => new Date().toISOString(),
    goDown: async () => undefined,
    comeBack: async () => undefined,
  });

  interceptHttp(
    http.all('http://127.0.0.1:4101/*', ({ request }) => serveInProcess(root.root.app, request)),
    http.all('http://127.0.0.1:4102/*', ({ request }) => serveInProcess(root.instance.app, request)),
  );

  it('revokes the app\'s clients at root with the worker\'s own client of root, registered as the worker starts', async () => {
    root.root.app.use('/api/instances', express.json(), instancesRouter({ instances: root.rootService, chart: async () => '', appClients: root.provider }));
    await root.provider.createAppClient({ instanceId: 'inst-u1', ownerId: 'u1', deploymentId: 'dep-shop', kind: 'app-api', name: 'Zapier' });
    await startClusterWorker(instanceSettings({
      ROOT_URL: root.root.url, INSTANCE_ID: 'inst-u1', INSTANCE_OWNER_ID: 'u1', PUBLIC_URL: root.instance.url,
      INSTANCE_CLIENT_KEY: String(root.clientKeys.privateKey.export({ type: 'pkcs8', format: 'pem' })), INSTANCE_REGISTRATION_TOKEN: root.registrationCode,
    }));

    await world.served.RevokeAppClientsActivity!({ deploymentRecordId: 'dep-shop' });

    expect(await root.provider.listAppClients('inst-u1', 'dep-shop')).toEqual([]);
  });
});
