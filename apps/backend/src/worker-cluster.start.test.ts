import { generateKeyPairSync } from 'node:crypto';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { clusterWorkerSettingsFrom } from './platform/index.js';
import { memoryDatabase } from './platform/testing/memory-database.js';
import { testIdentityKey, testKeyEnv } from './platform/testing/keys.js';

const world = vi.hoisted(() => ({
  runs: [] as Array<{ command: string; args: readonly string[] }>,
  answer: { code: 0, stdout: 'ok', stderr: '' },
  heard: [] as string[],
  checks: new Map<string, () => Promise<void>>(),
  activities: [] as string[],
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
  backendWorkerOnceTemporalAnswers: async (_settings: unknown, _tag: unknown, options: { activities: Record<string, unknown> }) => {
    world.activities = Object.keys(options.activities).sort();
    return { options };
  },
}));

const { startClusterWorker } = await import('./worker-cluster.js');

const REFUSED = 'The connection to the server 10.43.0.1:443 was refused - did you specify the right host or port?';

function instanceSettings() {
  const folder = mkdtempSync(join(tmpdir(), 'koala-worker-cluster-'));
  writeFileSync(join(folder, 'ca.crt'), 'a CA');
  return clusterWorkerSettingsFrom({
    NODE_ENV: 'development', ...testKeyEnv('worker-cluster-start'), ROLE: 'instance', MONGO_URI: 'mongodb://127.0.0.1:1/koala',
    TEMPORAL_CONNECTION_ADDRESS: '127.0.0.1:1', TEMPORAL_NAMESPACE: 'default', TEMPORAL_TLS_CA: join(folder, 'ca.crt'), DATA_DIR: folder,
    HEALTH_PORT: '0', TEMPORAL_METRICS_PORT: '0', TERRAFORM_STATE: 'local', REGISTRY_PULL_HOST: '127.0.0.1:1',
    GITEA_URL: 'http://127.0.0.1:1', GITEA_REACHES_KOALA_AT: 'http://127.0.0.1:1', INFISICAL_URL: 'http://127.0.0.1:1',
    INSTANCE_ID: 'inst-1', INSTANCE_OWNER_ID: 'owner-1', ROOT_URL: 'http://127.0.0.1:1', ROOT_PUBLIC_KEYS: Buffer.from(String(generateKeyPairSync('ed25519').publicKey.export({ type: 'spki', format: 'pem' }))).toString('base64'), POD_NAMESPACE: 'nowrinkles',
    CRAWL4AI_API_TOKEN: 'crawlToken40', QDRANT_API_KEY: 'qdrantKey40', KOALA_RELEASE_REVISION: '1', INSTANCE_CLIENT_KEY: testIdentityKey(), INSTANCE_REGISTRATION_TOKEN: 'code',
    POD_NAME: 'luno-worker-cluster-7d9f-abcde', INSTANCE_MACHINE_ID: 'desk', KUBERNETES_SERVICE_HOST: '10.43.0.1', KUBERNETES_SERVICE_PORT: '443',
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
