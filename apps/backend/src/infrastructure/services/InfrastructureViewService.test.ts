import { describe, expect, it } from 'vitest';
import { mock } from 'vitest-mock-extended';
import type { Overview, Viewer } from '../../monitoring/index.js';
import type { RunningItem } from '../lib/running.js';
import type { WorkFailure } from '../lib/work-failures.js';
import type { BrokenWorkload, ClusterContents, UnreadCluster } from './ClusterContentsService.js';
import { idsToClear, InfrastructureViewService, waitingOnPerson, withdrawnBindingsOf, type InfrastructureViewDeps } from './InfrastructureViewService.js';
import { memoryDatabase } from '../../platform/testing/memory-database.js';
import type { DependencyDown, DependencyStateRow, Principal } from '../../platform/index.js';
import type { RunningView } from './RunningService.js';

const viewer = { id: 'person-1' } as Viewer;
const item = (workflowId: string, over: Partial<RunningItem> = {}): RunningItem => ({ workflowId, kind: 'tree', title: workflowId, since: 'x', opens: { kind: 'tree', id: 't' }, cancel: { how: 'workflow' }, ...over }) as unknown as RunningItem;
const broken = (name: string, about: BrokenWorkload['about']): BrokenWorkload => ({ name, about }) as unknown as BrokenWorkload;

function deps(over: { attention?: Overview['attention']; broken?: BrokenWorkload[]; unread?: UnreadCluster[]; running?: Awaited<ReturnType<InfrastructureViewDeps['running']['view']>>; dependencies?: { own: DependencyDown[]; workers: DependencyStateRow[] | Error } | undefined; signals?: boolean } = {}) {
  const monitoring = mock<InfrastructureViewDeps['monitoring']>();
  monitoring.overview.mockResolvedValue({ attention: over.attention ?? [] } as Overview);
  monitoring.koala.mockResolvedValue({ state: 'ok' } as never);
  const contents = mock<InfrastructureViewDeps['contents']>();
  contents.broken.mockResolvedValue({ workloads: over.broken ?? [], unread: over.unread ?? [] });
  const running = mock<InfrastructureViewDeps['running']>();
  running.view.mockResolvedValue(over.running ?? { ok: true, value: { items: [] } as unknown as RunningView });
  const failures = mock<InfrastructureViewDeps['failures']>();
  failures.shown.mockResolvedValue([{ id: 'run:a' } as WorkFailure]);
  const signals = mock<NonNullable<InfrastructureViewDeps['signals']>>();
  signals.open.mockResolvedValue([{ id: 's1' } as never]);
  const memory = mock<InfrastructureViewDeps['memory']>();
  memory.getKeepingState.mockResolvedValue(undefined);
  const withdrawn = mock<InfrastructureViewDeps['withdrawn']>();
  withdrawn.boundOf.mockResolvedValue([]);
  const all: InfrastructureViewDeps = { monitoring, contents, running, failures, memory, withdrawn, ...(over.dependencies ? { dependencies: { own: () => over.dependencies!.own, workers: async () => { const workers = over.dependencies!.workers; if (workers instanceof Error) throw workers; return workers; } } } : {}), ...(over.signals ? { signals } : {}) };
  return { all, monitoring, contents, running, failures, signals, memory, withdrawn };
}

describe('withdrawnBindingsOf', () => {
  it('names, from the records, the person\'s own project bound to an app Koala no longer deploys, and nothing to someone else', async () => {
    const db = memoryDatabase();
    await db.projects.saveProject({ id: 'p1', name: 'Shop', ownerId: 'ann', createdAt: 't', needs: [{ service: 'files', as: 's3' }] } as never);
    await db.infrastructure.saveDeployment({ id: 'd1', name: 'files', appType: 'minio', ownerId: 'ann', status: 'running', createdAt: 't' } as never);
    expect(await withdrawnBindingsOf(db).boundOf('ann')).toEqual([expect.objectContaining({ projectId: 'p1', projectName: 'Shop', appId: 'd1', appName: 'files' })]);
    expect(await withdrawnBindingsOf(db).boundOf('bob')).toEqual([]);
  });
});

describe('waitingOnPerson', () => {
  it('keeps the work that asks a question or waits for a step', () => {
    const items = [item('a'), item('b', { asking: ['allow?'] as never }), item('c', { waitsFor: ['Cut over'] as never }), item('d', { asking: [] as never })];
    expect(waitingOnPerson(items).map((entry) => entry.workflowId)).toEqual(['b', 'c']);
  });
});

describe('idsToClear', () => {
  it('clears everything when no ids are sent, only the ones named when a list is, and nothing sensible when it is not a list of text', () => {
    expect(idsToClear({})).toBe('all');
    expect(idsToClear(undefined)).toBe('all');
    expect(idsToClear({ ids: ['a', 'b'] })).toEqual(['a', 'b']);
    expect(idsToClear({ ids: [1] })).toBeUndefined();
    expect(idsToClear({ ids: 'a' })).toBeUndefined();
  });
});

describe('InfrastructureViewService', () => {
  it('puts the overview together from what monitoring, running work and failures say', async () => {
    const { all } = deps({ running: { ok: true, value: { items: [item('r1'), item('r2', { asking: ['q'] as never })] } as unknown as RunningView } });
    const overview = await new InfrastructureViewService(all).overview(viewer);
    expect(overview).toMatchObject({ running: 2, waiting: [{ workflowId: 'r2' }], failures: [{ id: 'run:a' }], signals: [], koala: { state: 'ok' } });
    expect(overview.dependencies).toEqual([]);
    expect(overview.runningProblem).toBeUndefined();
  });

  it('leaves out a broken workload of an app monitoring already says needs attention', async () => {
    const { all } = deps({
      attention: [{ subject: { kind: 'app', id: 'app-1' } }] as never,
      broken: [broken('w1', { kind: 'app', id: 'app-1' } as never), broken('w2', { kind: 'app', id: 'app-2' } as never), broken('w3', { kind: 'koala' } as never)],
    });
    expect((await new InfrastructureViewService(all).overview(viewer)).workloads.map((workload) => workload.name)).toEqual(['w2', 'w3']);
  });

  it('names each cluster whose workloads could not be read', async () => {
    const unread = [{ clusterId: 'c1', clusterName: 'desk', problem: 'it does not answer (connection refused)' }];
    const { all } = deps({ unread });
    expect(await new InfrastructureViewService(all).overview(viewer)).toMatchObject({ workloads: [], unreadClusters: unread });
  });

  it('fails the overview, saying why, when the clusters to read cannot be listed', async () => {
    const { all, contents } = deps();
    contents.broken.mockRejectedValue(new Error('the database is away'));
    await expect(new InfrastructureViewService(all).overview(viewer)).rejects.toThrow('the database is away');
  });

  it('says why running work could not be read instead of showing none', async () => {
    const { all } = deps({ running: { ok: false, status: 503, error: 'Temporal is not reachable' } });
    expect(await new InfrastructureViewService(all).overview(viewer)).toMatchObject({ running: 0, waiting: [], runningProblem: 'Temporal is not reachable' });
  });

  it('carries the open signals when it has them', async () => {
    const { all } = deps({ signals: true });
    expect(await new InfrastructureViewService(all).overview(viewer)).toMatchObject({ signals: [{ id: 's1' }] });
  });

  it('carries the dependencies that are down, root among them, to whoever runs this Koala and to nobody else', async () => {
    const root: DependencyDown = { dependency: 'root', name: 'Koala\'s root', since: '2026-10-29T10:00:00.000Z', reason: 'this instance\'s connection to it is closed', process: 'backend', where: 'https://app.example.com' };
    const gitea: DependencyStateRow = { process: 'worker-engine', dependency: 'gitea', state: 'down', since: '2026-10-29T10:05:00.000Z', reason: 'it refused the connection (ECONNREFUSED)', at: '2026-10-29T10:05:00.000Z' };
    const { all } = deps({ dependencies: { own: [root], workers: [gitea] } });
    const owner: Principal = { kind: 'person', id: 'owner', claims: [{ role: 'person' }, { role: 'operator' }, { role: 'instance-owner' }] };
    const member: Principal = { kind: 'person', id: 'member', claims: [{ role: 'person' }] };
    const seen = await new InfrastructureViewService(all).overview(owner);
    expect(seen.dependencies).toEqual([root, { dependency: 'gitea', name: 'Gitea', since: gitea.since, reason: gitea.reason, process: 'worker-engine' }]);
    expect(seen.dependenciesUnread).toBeUndefined();
    expect((await new InfrastructureViewService(all).overview(member)).dependencies).toEqual([]);
  });

  it('tells each person when their own memories stopped being consolidated, and why, and nothing once they are kept again', async () => {
    const { all, memory } = deps();
    memory.getKeepingState.mockImplementation(async (ownerId) => (ownerId === 'person-1'
      ? { ownerId, state: 'down', since: '2026-11-18T09:00:00.000Z', reason: 'Qdrant "vectors" is deployed but not answering: its pod is not ready', at: '2026-11-18T10:00:00.000Z' }
      : { ownerId, state: 'kept', at: '2026-11-18T10:00:00.000Z' }));
    const view = new InfrastructureViewService(all);
    expect((await view.overview(viewer)).memoryKeepingDown).toEqual({ since: '2026-11-18T09:00:00.000Z', reason: 'Qdrant "vectors" is deployed but not answering: its pod is not ready' });
    expect((await view.overview({ id: 'person-2' } as Viewer)).memoryKeepingDown).toBeUndefined();
    expect(memory.getKeepingState).toHaveBeenCalledWith('person-2');
  });

  it('tells each person which of their projects are bound to a MinIO app Koala no longer deploys, and no one else', async () => {
    const { all, withdrawn } = deps();
    const shop = { projectId: 'p1', projectName: 'Shop', appId: 'd1', appName: 'files', reason: 'Shop is bound to files, a MinIO app Koala no longer deploys: bind koala-store, Koala\'s own store, in its place, or its next deploy is refused' };
    withdrawn.boundOf.mockImplementation(async (ownerId) => (ownerId === 'person-1' ? [shop] : []));
    const view = new InfrastructureViewService(all);
    expect((await view.overview(viewer)).boundToWithdrawn).toEqual([shop]);
    expect((await view.overview({ id: 'person-2' } as Viewer)).boundToWithdrawn).toEqual([]);
  });

  it('tells the owner of this Koala which apps have not taken root\'s logout of someone, and why, to nobody else, and says so when root cannot be asked', async () => {
    const { all } = deps();
    const shop = { app: 'dep-shop', name: 'Shop sign-in', email: 'cy@example.com', why: 'removed-from-app' as const, since: '2026-12-20T09:00:00.000Z', attempts: 2, lastError: 'answered 502', lastTriedAt: '2026-12-20T09:02:00.000Z' };
    let waiting: () => Promise<typeof shop[]> = async () => [shop];
    const view = new InfrastructureViewService({ ...all, appLogouts: { logoutsWaiting: () => waiting() } });
    const owner: Principal = { kind: 'person', id: 'owner', claims: [{ role: 'person' }, { role: 'operator' }, { role: 'instance-owner' }] };
    const member: Principal = { kind: 'person', id: 'member', claims: [{ role: 'person' }] };
    expect((await view.overview(owner)).appLogouts).toEqual({ waiting: [shop] });
    expect((await view.overview(member)).appLogouts).toEqual({ waiting: [] });
    waiting = async () => { throw new Error('root answered 503: it is restarting'); };
    expect((await view.overview(owner)).appLogouts).toEqual({ waiting: [], unread: 'root answered 503: it is restarting' });
  });

  it('tells whoever runs this Koala that sandboxes\' egress proxy still holds grants from before, and since when, until it is synced', async () => {
    const { all } = deps();
    let behind: { since: string; reason: string } | undefined = { since: '2026-11-17T10:00:00.000Z', reason: 'it refused the connection (ECONNREFUSED)' };
    const view = new InfrastructureViewService({ ...all, egress: { proxyBehindSince: () => behind } });
    const owner: Principal = { kind: 'person', id: 'owner', claims: [{ role: 'person' }, { role: 'operator' }, { role: 'instance-owner' }] };
    const member: Principal = { kind: 'person', id: 'member', claims: [{ role: 'person' }] };
    expect((await view.overview(owner)).egressBehind).toEqual({ since: '2026-11-17T10:00:00.000Z', reason: 'it refused the connection (ECONNREFUSED)' });
    expect((await view.overview(member)).egressBehind).toBeUndefined();
    behind = undefined;
    expect((await view.overview(owner)).egressBehind).toBeUndefined();
  });

  it('says the workers\' dependencies could not be read instead of showing them all answering, keeping what this backend sees', async () => {
    const root: DependencyDown = { dependency: 'root', name: 'Koala\'s root', since: '2026-10-29T10:00:00.000Z', reason: 'this instance\'s connection to it is closed', process: 'backend' };
    const { all } = deps({ dependencies: { own: [root], workers: new Error('connection to 127.0.0.1:27017 closed') } });
    const owner: Principal = { kind: 'person', id: 'owner', claims: [{ role: 'person' }, { role: 'operator' }, { role: 'instance-owner' }] };
    const seen = await new InfrastructureViewService(all).overview(owner);
    expect(seen.dependencies).toEqual([root]);
    expect(seen.dependenciesUnread).toBe('connection to 127.0.0.1:27017 closed');
  });

  it('reads a cluster\'s contents and clears failures as the viewer', async () => {
    const { all, contents, failures } = deps();
    contents.contents.calledWith(viewer, 'c1').mockResolvedValue({ workloads: [] } as unknown as ClusterContents);
    failures.clear.calledWith('person-1', 'all').mockResolvedValue(3);
    const service = new InfrastructureViewService(all);
    expect(await service.cluster(viewer, 'c1')).toEqual({ workloads: [] });
    expect(await service.clearFailures(viewer, 'all')).toBe(3);
  });
});
