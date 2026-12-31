import { Router } from 'express';
import { afterEach, describe, expect, it } from 'vitest';
import { mock } from 'vitest-mock-extended';
import { DependencyStates, type ClusterMetadata, type Database, type DeploymentMetadata } from '../../platform/index.js';
import { routesInProcess, type InProcessRoutes } from '../../platform/testing/routes.js';
import { projectReachIn } from '../../projects/index.js';
import { REPLACE_AGENT } from '../lib/release-run.js';
import type { ConversationNoticeService } from '../../engine/index.js';
import type { AppExposureService, ClusterService, TemporalBridge } from '../../infrastructure/index.js';
import { memoryDatabase } from '../../platform/testing/memory-database.js';
import type { OdooRelease } from '../lib/odoo-release.js';
import { wireReleases, type ReleasesWiringDeps } from './releases.js';

const release = (id: string, projectId: string, state: OdooRelease['state'], updatedAt = 't1'): OdooRelease =>
  ({ id, ownerId: 'bo', projectId, pipelineRunId: 'b1', commit: 'abc', image: 'reg/shop:abc', state, startedAt: 't1', updatedAt });

const ending: Array<() => Promise<void>> = [];
afterEach(async () => { for (const end of ending.splice(0)) await end(); });

const everythingInMemoryDone = (): Promise<void> => new Promise((done) => { setImmediate(done); });

async function wired(): Promise<{ db: Database; placed: string[]; told: string[]; routes: InProcessRoutes }> {
  const db = memoryDatabase();
  await db.infrastructure.saveCluster({ id: 'c1', name: 'desk', machineId: 'desk', status: 'healthy', ownerId: 'bo' } as ClusterMetadata);
  for (const [id, name] of [['p1', 'Shop'], ['p2', 'Till']] as const) {
    await db.projects.saveProject({ id, name, ownerId: 'bo', appType: 'gitapp', targetClusterId: 'c1', roles: [], createdAt: 't' });
  }
  await db.infrastructure.saveDeploymentInfo({ id: 'shop-app', name: 'Shop', clusterId: 'c1', strategy: 'native', appType: 'odoo-project', status: 'running', ownerId: 'bo', gitappProjectId: 'p1' });
  const placed: string[] = [];
  const told: string[] = [];
  const exposure = mock<AppExposureService>();
  exposure.placeAgain.mockImplementation(async (id) => { placed.push(id); });
  const addressed = async (id: string, address: Partial<DeploymentMetadata>): Promise<DeploymentMetadata> => {
    await db.infrastructure.saveDeploymentInfo({ id, ...address });
    return (await db.infrastructure.getDeployments()).find((deployment) => deployment.id === id)!;
  };
  exposure.exposeLocal.mockImplementation((id) => addressed(id, { localExposureUrl: 'http://shop.localhost' }));
  exposure.exposePublic.mockImplementation((id) => addressed(id, { publicExposureUrl: 'https://shop.example.com' }));
  const clusters = mock<ClusterService>();
  clusters.getByIdUnscoped.mockImplementation(async (id) => (await db.infrastructure.getClusters()).find((cluster) => cluster.id === id));
  const tenant = Router();
  const dependencies = new DependencyStates({ process: 'backend', described: ['mongo', 'temporal'], log: () => undefined });
  const { odooReleases } = wireReleases({
    ...mock<ReleasesWiringDeps>(),
    db, exposure, dependencies, clusters, tenant,
    projectReach: projectReachIn(db.projects),
    temporalBridge: mock<TemporalBridge>(),
    notices: mock<ConversationNoticeService>(),
    io: { to: () => ({ emit: (channel: string, sent: OdooRelease) => { if (channel === 'odoo-release-updated') told.push(`${sent.id} ${sent.state}`); return true; } }) } as unknown as ReleasesWiringDeps['io'],
    postNotice: () => undefined,
  });
  ending.push(async () => { await odooReleases.stop(); dependencies.stop(); });
  await odooReleases.start();
  const routes = await routesInProcess({ db, prefix: '/', router: () => tenant, user: { id: 'bo', email: 'bo@example.com' }, claims: { role: 'instance', instanceOwnerId: 'bo' } });
  return { db, placed, told, routes };
}

describe('a project\'s app, on the project\'s page', () => {
  it('is shown to its owner with no address, and opened where they ask: on this machine, or to anyone', async () => {
    const { routes } = await wired();
    expect(await routes.get('/api/projects/p1/app')).toMatchObject({ status: 200, data: { app: { id: 'shop-app', name: 'Shop', status: 'running', local: {}, public: {} } } });
    expect(await routes.get('/api/projects/p2/app')).toMatchObject({ status: 200, data: { app: null } });
    expect(await routes.post('/api/projects/p1/app/open', { mode: 'local' })).toMatchObject({ status: 200, data: { app: { local: { app: 'http://shop.localhost' }, public: {} } } });
    expect(await routes.post('/api/projects/p1/app/open', { mode: 'public' })).toMatchObject({ status: 200, data: { app: { local: { app: 'http://shop.localhost' }, public: { app: 'https://shop.example.com' } } } });
  });
});

describe('starting a project from a client\'s database, on the project\'s page', () => {
  it('is open to a project released as Odoo, and says why it is not to one whose build is only put on', async () => {
    const { db, routes } = await wired();
    await db.projects.saveProjectInfo({ id: 'p2', release: { agent: REPLACE_AGENT } });
    expect(await routes.get('/api/projects/p1/import')).toMatchObject({ status: 200, data: { open: true } });
    expect(await routes.get('/api/projects/p2/import')).toMatchObject({ status: 200, data: { open: false, why: 'Till is not released with an app that can start from a client\'s database' } });
  });
});

describe('a project\'s app whose release changed what answers at its address', () => {
  it('is routed again once the release is live, and never while it is still being put on', async () => {
    const { db, placed, told } = await wired();
    await db.releases.saveOdooRelease(release('r1', 'p1', 'preparing'));
    await everythingInMemoryDone();
    expect([told, placed]).toEqual([['r1 preparing'], []]);
    await db.releases.saveOdooRelease(release('r1', 'p1', 'live', 't2'));
    await everythingInMemoryDone();
    expect([told, placed]).toEqual([['r1 preparing', 'r1 live'], ['shop-app']]);
  });

  it('is routed again alone: a project with no app yet, or one that is gone, routes nothing', async () => {
    const { db, placed, told } = await wired();
    await db.releases.saveOdooRelease(release('r2', 'p2', 'live'));
    await db.releases.saveOdooRelease(release('r3', 'gone', 'live'));
    await everythingInMemoryDone();
    expect(told).toEqual(['r2 live', 'r3 live']);
    expect(placed).toEqual([]);
    await db.releases.saveOdooRelease(release('r1', 'p1', 'live'));
    await everythingInMemoryDone();
    expect(placed).toEqual(['shop-app']);
  });
});
