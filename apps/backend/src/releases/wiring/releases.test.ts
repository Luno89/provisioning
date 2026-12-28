import { afterEach, describe, expect, it } from 'vitest';
import { mock } from 'vitest-mock-extended';
import { DependencyStates, type ClusterMetadata, type Database } from '../../platform/index.js';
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

async function wired(): Promise<{ db: Database; placed: string[]; told: string[] }> {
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
  const dependencies = new DependencyStates({ process: 'backend', described: ['mongo', 'temporal'], log: () => undefined });
  const { odooReleases } = wireReleases({
    ...mock<ReleasesWiringDeps>(),
    db, exposure, dependencies,
    clusters: mock<ClusterService>(),
    temporalBridge: mock<TemporalBridge>(),
    notices: mock<ConversationNoticeService>(),
    tenant: { use: () => undefined },
    io: { to: () => ({ emit: (channel: string, sent: OdooRelease) => { if (channel === 'odoo-release-updated') told.push(`${sent.id} ${sent.state}`); return true; } }) } as unknown as ReleasesWiringDeps['io'],
    postNotice: () => undefined,
  });
  ending.push(async () => { await odooReleases.stop(); dependencies.stop(); });
  await odooReleases.start();
  return { db, placed, told };
}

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
