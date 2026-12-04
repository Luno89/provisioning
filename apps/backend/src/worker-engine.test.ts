import { generateKeyPairSync } from 'node:crypto';
import { afterEach, describe, expect, it } from 'vitest';
import { DependencyStates, engineWorkerSettingsFrom } from './platform/index.js';
import { clusterAccessFrom } from './infrastructure/index.js';
import { dependencyStatesFor } from './platform/wiring/dependencies.js';
import { memoryDatabase } from './platform/testing/memory-database.js';
import { testDataDir } from './platform/testing/data-dir.js';
import { testIdentityKey, testKeyEnv } from './platform/testing/keys.js';
import { buildActivities, engineWorkerSetup } from './worker-engine.js';

const away = 'http://127.0.0.1:1';
const rootKey = Buffer.from(String(generateKeyPairSync('ed25519').publicKey.export({ type: 'spki', format: 'pem' }))).toString('base64');

const onAnInstance = () => engineWorkerSettingsFrom({
  NODE_ENV: 'development', ...testKeyEnv('engine-unit'), ROLE: 'instance', MONGO_URI: 'mongodb://127.0.0.1:1/koala',
  TEMPORAL_CONNECTION_ADDRESS: '127.0.0.1:1', TEMPORAL_NAMESPACE: 'default', TEMPORAL_TLS_CA: `${testDataDir()}/no-ca.pem`, DATA_DIR: testDataDir(),
  HEALTH_PORT: '0', TEMPORAL_ENGINE_METRICS_PORT: '0', PUBLIC_URL: away, TERRAFORM_STATE: 'local',
  INSTANCE_ID: 'inst-1', INSTANCE_OWNER_ID: 'owner-1', INSTANCE_MACHINE_ID: 'machine-desk', ROOT_URL: away, ROOT_PUBLIC_KEYS: rootKey, INSTANCE_CLIENT_KEY: testIdentityKey(), INSTANCE_REGISTRATION_TOKEN: 'code', POD_NAME: 'luno-worker-engine-7d9f-abcde',
  GITEA_URL: away, GITEA_REACHES_KOALA_AT: away, INFISICAL_URL: away, MINIO_ENDPOINT: '127.0.0.1:1', MINIO_ROOT_USER: 'koala', MINIO_ROOT_PASSWORD: 'not-a-secret', MINIO_BUCKET: 'koala',
  KOALA_REGISTRY: '127.0.0.1:1', KOALA_REGISTRY_PUSH: '127.0.0.1:1', REGISTRY_PULL_HOST: '127.0.0.1:1',
  SEARXNG_URL: away, CRAWL4AI_URL: away, CRAWL4AI_API_TOKEN: 'crawl-token', QUICKWIT_URL: away, QDRANT_URL: away, QDRANT_API_KEY: 'vectors', TEI_URL: away, CHECKS_API_URL: `${away}/api`,
});

const made: DependencyStates[] = [];
afterEach(() => { for (const states of made.splice(0)) states.stop(); });

describe('setting the engine worker up', () => {
  it('checks its own cluster among what it depends on, and refuses to go on without Temporal\'s certificate authority', async () => {
    const settings = onAnInstance();
    const states = new DependencyStates({ process: settings.koalaProcess, described: ['cluster'] });
    made.push(states);
    await expect(engineWorkerSetup(settings, async () => states)).rejects.toThrow(`Temporal's certificate authority is not at ${settings.temporal.caPath}`);
    await states.start();
    expect(states.stateOf('cluster')).toMatchObject({ state: 'down' });
  });

  it('watches its dependencies knowing Koala\'s own cluster as the one it runs on', async () => {
    const settings = onAnInstance();
    const states = new DependencyStates({ process: settings.koalaProcess, described: ['cluster'] });
    made.push(states);
    let koalasCluster: (() => string) | undefined;
    await expect(engineWorkerSetup(settings, async (_settings, _telemetry, reaching) => { koalasCluster = reaching.koalasCluster; return states; })).rejects.toThrow(`Temporal's certificate authority is not at ${settings.temporal.caPath}`);
    expect(koalasCluster?.()).toBe(clusterAccessFrom(settings.clusters, { role: settings.role.role }).own().clusterId);
  });
});

describe('building the engine worker\'s activities', () => {
  it('refuses when the worker has no pod of its own, since every Gitea token it makes carries the pod that made it', async () => {
    const settings = { ...onAnInstance(), pod: { off: 'this worker runs as a process' } };
    const states = dependencyStatesFor(settings);
    made.push(states);
    await expect(buildActivities(settings, states, memoryDatabase())).rejects.toThrow('the engine worker makes Gitea tokens, which carry the pod that made them: this worker runs as a process');
  });
});
