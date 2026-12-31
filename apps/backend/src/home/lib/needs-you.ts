import type { SignalView } from '../../engine/index.js';
import type { InfrastructureOverview } from '../../infrastructure/index.js';
import type { AppLogoutWaiting } from '../../instances/index.js';
import type { Overview } from '../../monitoring/index.js';
import type { DependencyDown } from '../../platform/index.js';
import type { NamedMessage, WaitingDesign } from '../../projects/index.js';

type Attention = Overview['attention'][number];
type FiringAlert = Overview['firing'][number];
type BrokenWorkload = InfrastructureOverview['workloads'][number];
type UnreadCluster = InfrastructureOverview['unreadClusters'][number];
type RunningItem = InfrastructureOverview['waiting'][number];
type WorkFailure = InfrastructureOverview['failures'][number];
type WithdrawnBinding = InfrastructureOverview['boundToWithdrawn'][number];
type ProxyBehind = NonNullable<InfrastructureOverview['egressBehind']>;
type OpensAt = RunningItem['opens'];

export type HomeOpens =
  | { kind: 'chat'; id: string }
  | { kind: 'plan'; id: string }
  | { kind: 'story'; treeId: string; branchId: string; leafId: string }
  | { kind: 'project'; id: string; tab?: 'releases' | undefined }
  | { kind: 'room'; projectId: string; room: string }
  | { kind: 'app'; id: string; tab?: 'people' | undefined }
  | { kind: 'machine'; id: string; tab: 'details' }
  | { kind: 'settings'; section: 'koala' }
  | { kind: 'agents' }
  | { kind: 'activity' };

export interface ApprovalWaiting {
  id: string;
  command: string;
  createdAt: string;
  leafId: string;
  projectId?: string | undefined;
}

export interface StoryToReview {
  leafId: string;
  title: string;
  branchId: string;
  treeId: string;
  plan: string;
  claimedAt: string;
}

export interface ReleaseWaiting {
  id: string;
  projectId: string;
  project: string;
  commit: string;
  since: string;
}

export type HomeLine = { id: string; opens?: HomeOpens | undefined } & (
  | { kind: 'approval'; approval: ApprovalWaiting }
  | { kind: 'waiting'; item: RunningItem }
  | { kind: 'review'; story: StoryToReview }
  | { kind: 'release'; release: ReleaseWaiting }
  | { kind: 'design'; design: WaitingDesign }
  | { kind: 'named'; message: NamedMessage }
  | { kind: 'dependency'; downs: DependencyDown[] }
  | { kind: 'egress'; behind: ProxyBehind }
  | { kind: 'memory-keeping'; down: { since: string; reason: string } }
  | { kind: 'app-logout'; logout: AppLogoutWaiting }
  | { kind: 'withdrawn'; bound: WithdrawnBinding }
  | { kind: 'signal'; signal: SignalView }
  | { kind: 'cluster-unread'; cluster: UnreadCluster }
  | { kind: 'health'; item: Attention }
  | { kind: 'workload'; workload: BrokenWorkload }
  | { kind: 'failure'; failure: WorkFailure }
  | { kind: 'alert'; alert: FiringAlert }
);

export interface HomeUnread {
  what: string;
  why: string;
}

export interface NeedsYou {
  count: number;
  lines: HomeLine[];
  unread: HomeUnread[];
}

export interface HomeView {
  needsYou: NeedsYou;
  checkedAt: string;
}

export const HOME_CHANGED = 'home-changed';

export type AttentionRead = Pick<InfrastructureOverview,
  'workloads' | 'unreadClusters' | 'waiting' | 'runningProblem' | 'failures' | 'dependencies' | 'dependenciesUnread' | 'egressBehind' | 'memoryKeepingDown' | 'signals' | 'boundToWithdrawn' | 'appLogouts'
> & { monitoring: Pick<Overview, 'attention' | 'firing'> };

export type SourceRead<T> = { ok: true; value: T } | { ok: false; why: string };

export interface HomeRead {
  attention: SourceRead<AttentionRead>;
  approvals: SourceRead<readonly ApprovalWaiting[]>;
  reviews: SourceRead<readonly StoryToReview[]>;
  releases: SourceRead<readonly ReleaseWaiting[]>;
  designs: SourceRead<readonly WaitingDesign[]>;
  named: SourceRead<readonly NamedMessage[]>;
}

export const SOURCES: Record<keyof HomeRead, string> = {
  attention: 'what is broken or failed',
  approvals: 'the commands waiting for your yes',
  reviews: 'the stories waiting for your review',
  releases: 'the releases waiting for your yes',
  designs: 'the designs waiting for a yes',
  named: 'the messages that name you',
};

const KOALA_ITSELF: HomeOpens = { kind: 'settings', section: 'koala' };

const machine = (id: string): HomeOpens => ({ kind: 'machine', id, tab: 'details' });

export function opensFor(opens: OpensAt): HomeOpens {
  if (opens.kind === 'checks') return { kind: 'agents' };
  if (opens.kind === 'temporal' || !opens.id) return { kind: 'activity' };
  if (opens.kind === 'tree') return { kind: 'plan', id: opens.id };
  return { kind: opens.kind, id: opens.id };
}

const isRootDown = (down: DependencyDown): boolean => down.dependency === 'root' && !down.refused;

const earliest = (downs: readonly DependencyDown[]): string => downs.map((down) => down.since).sort()[0]!;

function dependencyLines(downs: readonly DependencyDown[]): HomeLine[] {
  const groups = new Map<string, DependencyDown[]>();
  for (const down of downs) {
    const key = down.refused ? `${down.dependency}:refused` : down.dependency;
    groups.set(key, [...(groups.get(key) ?? []), down]);
  }
  return [...groups.entries()]
    .sort(([, a], [, b]) => Number(isRootDown(b[0]!)) - Number(isRootDown(a[0]!)) || earliest(a).localeCompare(earliest(b)))
    .map(([key, group]) => ({ id: `dependency:${key}`, kind: 'dependency', downs: group, opens: KOALA_ITSELF }));
}

function alertOpens(alert: FiringAlert): HomeOpens {
  if (alert.about.kind === 'app') return { kind: 'app', id: alert.about.deploymentId };
  return alert.about.kind === 'cluster' ? machine(alert.clusterId) : KOALA_ITSELF;
}

function waitingLines(attention: AttentionRead): HomeLine[] {
  return attention.waiting.map((item) => ({ id: `waiting:${item.workflowId}`, kind: 'waiting', item, opens: opensFor(item.opens) }));
}

function brokenLines(attention: AttentionRead): HomeLine[] {
  return [
    ...dependencyLines(attention.dependencies),
    ...(attention.egressBehind ? [{ id: 'egress', kind: 'egress', behind: attention.egressBehind, opens: KOALA_ITSELF } satisfies HomeLine] : []),
    ...(attention.memoryKeepingDown ? [{ id: 'memory-keeping', kind: 'memory-keeping', down: attention.memoryKeepingDown, opens: { kind: 'agents' } } satisfies HomeLine] : []),
    ...(attention.appLogouts?.waiting ?? []).map((logout): HomeLine => ({ id: `app-logout:${logout.app}:${logout.since}:${logout.email ?? ''}`, kind: 'app-logout', logout, opens: { kind: 'app', id: logout.app, tab: 'people' } })),
    ...attention.boundToWithdrawn.map((bound): HomeLine => ({ id: `withdrawn:${bound.projectId}:${bound.appId}`, kind: 'withdrawn', bound, opens: { kind: 'project', id: bound.projectId } })),
    ...attention.signals.map((signal): HomeLine => ({ id: `signal:${signal.id}`, kind: 'signal', signal, ...(signal.conversationId ? { opens: { kind: 'chat', id: signal.conversationId } } : {}) })),
    ...attention.unreadClusters.map((cluster): HomeLine => ({ id: `cluster-unread:${cluster.clusterId}`, kind: 'cluster-unread', cluster, opens: machine(cluster.clusterId) })),
    ...attention.monitoring.attention.map((item): HomeLine => ({ id: `health:${item.subject.kind}:${item.subject.id}`, kind: 'health', item, opens: item.subject.kind === 'app' ? { kind: 'app', id: item.subject.id } : machine(item.subject.id) })),
    ...attention.workloads.map((workload): HomeLine => ({ id: `workload:${workload.clusterId}/${workload.namespace}/${workload.kind}/${workload.name}`, kind: 'workload', workload, opens: machine(workload.clusterId) })),
    ...attention.failures.map((failure): HomeLine => ({ id: `failure:${failure.id}`, kind: 'failure', failure, opens: opensFor(failure.opens) })),
    ...attention.monitoring.firing.map((alert): HomeLine => ({ id: `alert:${alert.clusterId}:${alert.key}`, kind: 'alert', alert, opens: alertOpens(alert) })),
  ];
}

function unreadWithin(attention: AttentionRead): HomeUnread[] {
  return [
    ...(attention.runningProblem ? [{ what: 'what is running and waits on you', why: attention.runningProblem }] : []),
    ...(attention.dependenciesUnread ? [{ what: 'what the workers see of their dependencies', why: attention.dependenciesUnread }] : []),
    ...(attention.appLogouts?.unread ? [{ what: 'whether your apps took every logout', why: attention.appLogouts.unread }] : []),
  ];
}

export function needsYou(read: HomeRead): { lines: HomeLine[]; unread: HomeUnread[] } {
  const attention = read.attention.ok ? read.attention.value : undefined;
  const approvals = read.approvals.ok ? [...read.approvals.value].sort((a, b) => a.createdAt.localeCompare(b.createdAt)) : [];
  const reviews = read.reviews.ok ? [...read.reviews.value].sort((a, b) => a.claimedAt.localeCompare(b.claimedAt)) : [];
  const releases = read.releases.ok ? [...read.releases.value].sort((a, b) => a.since.localeCompare(b.since)) : [];
  const designs = read.designs.ok ? [...read.designs.value].sort((a, b) => a.since.localeCompare(b.since)) : [];
  const named = read.named.ok ? [...read.named.value].sort((a, b) => a.at.localeCompare(b.at)) : [];
  const lines: HomeLine[] = [
    ...approvals.map((approval): HomeLine => ({ id: `approval:${approval.id}`, kind: 'approval', approval })),
    ...(attention ? waitingLines(attention) : []),
    ...reviews.map((story): HomeLine => ({ id: `review:${story.leafId}`, kind: 'review', story, opens: { kind: 'story', treeId: story.treeId, branchId: story.branchId, leafId: story.leafId } })),
    ...releases.map((release): HomeLine => ({ id: `release:${release.id}`, kind: 'release', release, opens: { kind: 'project', id: release.projectId, tab: 'releases' } })),
    ...designs.map((design): HomeLine => ({ id: `design:${design.designId}`, kind: 'design', design, opens: design.room ? { kind: 'room', projectId: design.projectId, room: design.room } : { kind: 'project', id: design.projectId } })),
    ...named.map((message): HomeLine => ({ id: `named:${message.conversationId}:${message.messageId}`, kind: 'named', message, opens: { kind: 'room', projectId: message.projectId, room: message.room } })),
    ...(attention ? brokenLines(attention) : []),
  ];
  const sources = Object.keys(SOURCES) as (keyof HomeRead)[];
  const unread: HomeUnread[] = [
    ...sources.flatMap((source) => { const one = read[source]; return one.ok ? [] : [{ what: SOURCES[source], why: one.why }]; }),
    ...(attention ? unreadWithin(attention) : []),
  ];
  return { lines, unread };
}

export const movedFrom = (told: readonly string[] | undefined, now: readonly string[]): boolean =>
  told !== undefined && (told.length !== now.length || told.some((id, at) => id !== now[at]));
