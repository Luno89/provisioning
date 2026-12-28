import type { SignalView } from '../../engine/index.js';
import type { RunningItem } from '../lib/running.js';
import type { WorkFailure } from '../lib/work-failures.js';
import type { BrokenAcrossClusters, BrokenWorkload, ClusterContents, UnreadCluster } from './ClusterContentsService.js';
import type { KoalaView, Overview, Viewer } from '../../monitoring/index.js';
import type { KeepingRecords } from '../../memory/index.js';
import type { RunningOutcome, RunningView } from './RunningService.js';
import type { ProxyBehind } from './EgressService.js';
import type { WithdrawnBinding } from '../lib/withdrawn-apps.js';
import type { AppLogoutWaiting } from '../../instances/index.js';
import { bindingsToWithdrawnApps } from '../lib/binding-resolve.js';
import { allowed, downAcross, type Database, type DependencyDown, type DependencyStateRow } from '../../platform/index.js';

export interface InfrastructureOverview {
  monitoring: Overview;
  koala: KoalaView;
  workloads: BrokenWorkload[];
  unreadClusters: UnreadCluster[];
  waiting: RunningItem[];
  running: number;
  runningProblem?: string | undefined;
  failures: WorkFailure[];
  dependencies: DependencyDown[];
  dependenciesUnread?: string | undefined;
  egressBehind?: ProxyBehind | undefined;
  memoryKeepingDown?: { since: string; reason: string } | undefined;
  signals: SignalView[];
  boundToWithdrawn: WithdrawnBinding[];
  appLogouts?: AppLogoutsView | undefined;
}

export interface AppLogoutsView {
  waiting: AppLogoutWaiting[];
  unread?: string | undefined;
}

export interface InfrastructureViewDeps {
  withdrawn: { boundOf(ownerId: string): Promise<WithdrawnBinding[]> };
  monitoring: { overview(viewer: Viewer): Promise<Overview>; koala(viewer: Viewer): Promise<KoalaView> };
  contents: { broken(viewer: Viewer): Promise<BrokenAcrossClusters>; contents(viewer: Viewer, clusterId: string): Promise<ClusterContents> };
  running: { view(ownerId: string): Promise<RunningOutcome<RunningView>> };
  failures: { shown(ownerId: string): Promise<WorkFailure[]>; clear(ownerId: string, ids: readonly string[] | 'all'): Promise<number> };
  memory: Pick<KeepingRecords, 'getKeepingState'>;
  dependencies?: { own(): DependencyDown[]; workers(): Promise<DependencyStateRow[]> } | undefined;
  signals?: { open(ownerId: string): Promise<SignalView[]> } | undefined;
  egress?: { proxyBehindSince(): ProxyBehind | undefined } | undefined;
  appLogouts?: { logoutsWaiting(): Promise<AppLogoutWaiting[]> } | undefined;
}

export const withdrawnBindingsOf = (db: Pick<Database, 'projects' | 'infrastructure'>): InfrastructureViewDeps['withdrawn'] => ({
  boundOf: async (ownerId) => {
    const [projects, deployments] = await Promise.all([db.projects.getProjects(), db.infrastructure.getDeployments()]);
    return bindingsToWithdrawnApps(projects, deployments, ownerId);
  },
});

export const waitingOnPerson =(items: readonly RunningItem[]): RunningItem[] =>
  items.filter((item) => (item.asking?.length ?? 0) > 0 || (item.waitsFor?.length ?? 0) > 0);

export function idsToClear(body: unknown): readonly string[] | 'all' | undefined {
  const ids = (body as { ids?: unknown } | undefined)?.ids;
  if (ids === undefined) return 'all';
  if (Array.isArray(ids) && ids.every((id) => typeof id === 'string')) return ids as string[];
  return undefined;
}

export class InfrastructureViewService {
  constructor(private readonly deps: InfrastructureViewDeps) {}

  async overview(viewer: Viewer): Promise<InfrastructureOverview> {
    const seesPlatform = (): boolean => allowed(viewer, 'see-platform-dependencies', { kind: 'install' });
    const seesDependencies = this.deps.dependencies && seesPlatform();
    const egressBehind = this.deps.egress && seesPlatform() ? this.deps.egress.proxyBehindSince() : undefined;
    const [monitoring, koala, broken, running, failures, signals, dependencies, keeping, boundToWithdrawn, appLogouts] = await Promise.all([
      this.deps.monitoring.overview(viewer),
      this.deps.monitoring.koala(viewer),
      this.deps.contents.broken(viewer),
      this.deps.running.view(viewer.id),
      this.deps.failures.shown(viewer.id),
      this.deps.signals ? this.deps.signals.open(viewer.id) : Promise.resolve([]),
      seesDependencies ? this.dependencies() : Promise.resolve<{ down: DependencyDown[]; unread?: string }>({ down: [] }),
      this.deps.memory.getKeepingState(viewer.id),
      this.deps.withdrawn.boundOf(viewer.id),
      this.appLogouts(viewer),
    ]);
    const appsTold = new Set(monitoring.attention.filter((entry) => entry.subject.kind === 'app').map((entry) => entry.subject.id));
    const workloads = broken.workloads.filter((workload) => !(workload.about.kind === 'app' && appsTold.has(workload.about.id)));
    return {
      monitoring,
      koala,
      workloads,
      unreadClusters: broken.unread,
      waiting: running.ok ? waitingOnPerson(running.value.items) : [],
      running: running.ok ? running.value.items.length : 0,
      ...(running.ok ? {} : { runningProblem: running.error }),
      failures,
      dependencies: dependencies.down,
      ...(dependencies.unread ? { dependenciesUnread: dependencies.unread } : {}),
      ...(egressBehind ? { egressBehind } : {}),
      ...(keeping?.state === 'down' ? { memoryKeepingDown: { since: keeping.since, reason: keeping.reason } } : {}),
      signals,
      boundToWithdrawn,
      ...(appLogouts ? { appLogouts } : {}),
    };
  }

  private async appLogouts(viewer: Viewer): Promise<AppLogoutsView | undefined> {
    const logouts = this.deps.appLogouts;
    if (!logouts) return undefined;
    if (!allowed(viewer, 'manage-people', { kind: 'instance-settings' })) return { waiting: [] };
    try {
      return { waiting: await logouts.logoutsWaiting() };
    } catch (err) {
      return { waiting: [], unread: (err as Error).message };
    }
  }

  private async dependencies(): Promise<{ down: DependencyDown[]; unread?: string }> {
    const states = this.deps.dependencies!;
    try {
      return { down: downAcross(states.own(), await states.workers()) };
    } catch (err) {
      return { down: downAcross(states.own(), []), unread: (err as Error).message };
    }
  }

  cluster(viewer: Viewer, clusterId: string): Promise<ClusterContents> {
    return this.deps.contents.contents(viewer, clusterId);
  }

  clearFailures(viewer: Viewer, ids: readonly string[] | 'all'): Promise<number> {
    return this.deps.failures.clear(viewer.id, ids);
  }
}
