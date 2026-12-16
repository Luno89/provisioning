import { describe, expect, it, vi } from 'vitest';
import { testDatabase } from '../platform/lib/test-database.js';
import type { ClusterMetadata, DeploymentMetadata } from '../platform/index.js';
import { EdgeAuthService } from '../instances/index.js';
import { startAppDeploy } from '../infrastructure/services/AppDeploy.js';
import { appDeployDepsFor } from '../infrastructure/testing/app-deploy-deps.js';
import { testClusterAccess } from '../infrastructure/testing/cluster-access.js';
import { seedAll } from './seed-all.js';

const OWNER = 'owner-1';
const CLUSTER: ClusterMetadata = { id: 'c1', name: 'mine', machineId: 'dev1', status: 'healthy', capacity: { cpuCores: 16, ramGb: 64 } } as ClusterMetadata;

const exposed = (id: string, host: string): Partial<DeploymentMetadata> & { id: string } => ({
  id,
  status: 'running',
  isExposedPublicly: true,
  publicHostname: host,
  publicExposureUrl: `https://${host}`,
});

const anonymousTo = (edge: EdgeAuthService, host: string) => edge.checkForwardAuth({
  host,
  uri: '/',
  proto: 'https',
  method: 'GET',
  accept: 'application/json',
});

describe('an app deployed before apps were private by default, when its Koala updates', () => {
  it('keeps answering anonymous visitors, while an app deployed now stays private', async () => {
    const db = await testDatabase();
    await db.infrastructure.saveCluster(CLUSTER);
    await db.infrastructure.saveDeployment({
      name: 'books', clusterId: 'c1', ownerId: OWNER, strategy: 'helm', appType: 'audiobookshelf',
      ...exposed('books', 'books-desk.nowrinkles.app'),
    } as DeploymentMetadata);

    const start = vi.fn(async () => ({}));
    const deps = appDeployDepsFor({
      db,
      client: () => ({ workflow: { start } }) as never,
      masterKey: 'test-key-that-is-at-least-32-characters-long' as never,
      clusterById: async (id) => (id === CLUSTER.id ? CLUSTER : undefined),
      handOver: (clusterId) => testClusterAccess(db).handOver(clusterId),
      logDir: '/tmp',
      toolCalling: {
        decide: async () => { throw new Error('only a vLLM asks how it calls tools'); },
        pick: async () => { throw new Error('only a vLLM asks how it calls tools'); },
      },
    });
    const shop = await startAppDeploy(deps, { name: 'shop', clusterId: 'c1', appType: 'wordpress' }, OWNER);
    await db.infrastructure.saveDeploymentInfo(exposed(shop.deployment.id, 'shop-desk.nowrinkles.app'));

    expect(await seedAll(db)).toMatchObject({ appsKeptPublic: 1 });
    expect(await seedAll(db)).toMatchObject({ appsKeptPublic: 0 });

    const edge = new EdgeAuthService({
      db,
      sessionSecret: 'edge-test-session-key-at-least-32-chars' as never,
      dataKey: 'edge-test-data-key-at-least-32-chars' as never,
      publicUrl: 'https://desk.nowrinkles.app',
      claims: { role: 'instance', instanceOwnerId: OWNER },
    });
    expect(await anonymousTo(edge, 'books-desk.nowrinkles.app')).toEqual({ kind: 'allow', headers: {} });
    expect(await anonymousTo(edge, 'shop-desk.nowrinkles.app')).toMatchObject({ kind: 'deny', status: 401 });
    expect(Object.fromEntries((await db.infrastructure.getDeployments()).map((dep) => [dep.name, dep.publicAccess]))).toEqual({ books: 'public', shop: 'private' });
  });
});
