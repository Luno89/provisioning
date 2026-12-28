import type { Router } from 'express';
import { describe, expect, it } from 'vitest';
import { mock } from 'vitest-mock-extended';
import type { ClusterMetadata, DeploymentMetadata, UserMetadata } from '../../platform/index.js';
import { memoryDatabase } from '../../platform/testing/memory-database.js';
import { PERSON, routesInProcess } from '../../platform/testing/routes.js';
import type { MonitoringService } from '../../monitoring/index.js';
import type { MemoryKeeperService } from '../../memory/index.js';
import type { ClusterContents } from '../services/ClusterContentsService.js';
import type { ClusterAccess } from '../services/ClusterAccess.js';
import type { TemporalBridge } from '../services/TemporalBridge.js';
import type { WorkFailureService } from '../services/WorkFailureService.js';
import { NotPlacedApps, wireRunning, workFailuresFor } from './running.js';

const desk = { id: 'machine-desk', name: 'desk', machineId: 'desk', status: 'healthy', ownerId: 'operator-1' } as ClusterMetadata;
const app = (id: string, ownerId: string): DeploymentMetadata => ({ id, name: id, namespace: id, clusterId: desk.id, strategy: 'helm', appType: 'wordpress', ownerId, status: 'running', createdAt: 'then' }) as DeploymentMetadata;
const pod = (namespace: string) => ({ metadata: { name: `${namespace}-0`, namespace, creationTimestamp: '2026-12-01T00:00:00Z', ownerReferences: [{ kind: 'StatefulSet', name: namespace, controller: true }] }, status: { phase: 'Running', containerStatuses: [{ ready: true, restartCount: 0, state: { running: {} } }] } });
const listOf = (items: unknown[]): string => JSON.stringify({ items });

describe('an exposed app that could not be placed again', () => {
  it('is shown to its owner among what failed, with why, once Koala keeps its failures', async () => {
    const db = memoryDatabase();
    await db.accounts.saveUser({ id: 'ann', email: 'ann@example.com', createdAt: 't', twoFactorEnabled: false, emailVerified: true } as UserMetadata);
    const counted: string[] = [];
    const notPlaced = new NotPlacedApps();
    const workFailures = workFailuresFor({ db, temporalBridge: mock<TemporalBridge>(), metrics: { failed: (kind) => { counted.push(kind); } }, records: async () => { throw new Error('an app that could not be placed is told from its own record'); } });
    notPlaced.keepIn(workFailures);

    await notPlaced.notPlaced(app('shop', 'ann'), 'the machine has no Traefik');

    expect(await workFailures.shown('ann')).toEqual([expect.objectContaining({ title: 'Routing shop\'s addresses to it again', reason: 'the machine has no Traefik' })]);
    expect(counted).toEqual(['deploy']);
  });

  it('is an error, never lost in silence, before Koala keeps its failures', async () => {
    await expect(new NotPlacedApps().notPlaced(app('shop', 'ann'), 'the machine has no Traefik'))
      .rejects.toThrow('shop could not be placed again, and Koala has not finished starting, so its owner cannot be told: the machine has no Traefik');
  });
});

describe('the infrastructure page as the running wiring mounts it', () => {
  it('shows a person on a cluster they do not own only the apps the records say are theirs', async () => {
    const db = memoryDatabase();
    await db.infrastructure.saveDeploymentInfo(app('shop', PERSON.id));
    await db.infrastructure.saveDeploymentInfo(app('ledger', 'someone-else'));
    const monitoring = mock<MonitoringService>();
    monitoring.clustersOf.mockResolvedValue([desk]);
    monitoring.ownsCluster.mockReturnValue(false);
    monitoring.reach.mockRejectedValue(new Error('no Prometheus answers on desk'));
    const access = mock<ClusterAccess>();
    access.kubectl.mockImplementation(async (_cluster, args) => (args[1] === 'pods' ? listOf([pod('shop'), pod('ledger')]) : args[1] === 'namespaces' ? listOf([{ metadata: { name: 'shop' } }, { metadata: { name: 'ledger' } }]) : listOf([])));
    access.helm.mockResolvedValue('[]');
    const mounted = new Map<string, Router>();
    wireRunning({
      tenant: { use: (path, router) => mounted.set(path, router) },
      db,
      temporalBridge: mock<TemporalBridge>(),
      monitoring,
      workFailures: mock<WorkFailureService>(),
      records: async () => { throw new Error('the infrastructure page reads no running records for a cluster'); },
      checks: { cancel: async () => false },
      trees: { stop: async () => ({ ok: false, status: 409, error: 'no tree runs' }) },
      runs: { cancel: async () => undefined },
      bench: {},
      keeper: mock<MemoryKeeperService>(),
      access,
    });
    const routes = await routesInProcess({ router: () => mounted.get('/api/infrastructure')!, prefix: '/api/infrastructure', db, user: PERSON });

    const answer = await routes.get<ClusterContents>(`/api/infrastructure/clusters/${desk.id}`);

    expect(answer.status, answer.text).toBe(200);
    expect(answer.data.workloads.map((workload) => [workload.name, workload.state])).toEqual([['shop', 'ok']]);
  });
});
