
export type WorkloadHealth = 'healthy' | 'starting' | 'unhealthy' | 'unknown';

export interface WorkloadStatus {
  health: WorkloadHealth;
  reason: string;
}

const RESTARTS_BEFORE_FAILING = 3;

export const RECENT_RESTART_MS = 60 * 60_000;

const REFUSED = new Set([
  'ImagePullBackOff',
  'ErrImagePull',
  'InvalidImageName',
  'CreateContainerConfigError',
  'CreateContainerError',
]);

const PULLING = new Set(['ImagePullBackOff', 'ErrImagePull']);

const TOLD_WHY = new Set(['CreateContainerError']);

const KUBELET_PULL_LIMIT = /pull QPS exceeded/;

export const heldByPullLimit = (container: ContainerLike): boolean => {
  const waiting = container.state?.waiting;
  return PULLING.has(waiting?.reason ?? '') && KUBELET_PULL_LIMIT.test(waiting?.message ?? '');
};

export interface ContainerLike {
  name?: string;
  image?: string;
  ready?: boolean;
  restartCount?: number;
  state?: { waiting?: { reason?: string; message?: string }; terminated?: Terminated };
  lastState?: { terminated?: Terminated & { finishedAt?: string } };
}

interface Terminated { reason?: string; exitCode?: number; message?: string }

interface PodLike {
  metadata?: { name?: string; namespace?: string; deletionTimestamp?: string };
  status?: {
    phase?: string;
    conditions?: { type?: string; status?: string }[];
    initContainerStatuses?: ContainerLike[];
    containerStatuses?: ContainerLike[];
  };
}

export type Trouble =
  | { kind: 'refused'; reason: string }
  | { kind: 'crashing'; name: string; reason: string; exitedAt: number; restarts: number };

function pulled(container: ContainerLike): string {
  const message = container.state?.waiting?.message;
  if (!container.image) return message ? `: ${message}` : '';
  return `, its image ${container.image} could not be pulled${message ? `: ${message}` : ''}`;
}

const told = (waiting: string, container: ContainerLike): string => {
  const message = container.state?.waiting?.message;
  return TOLD_WHY.has(waiting) && message ? `: ${message}` : '';
};

function troubleOf(name: string, container: ContainerLike): Trouble | undefined {
  const waiting = container.state?.waiting?.reason;
  if (waiting === 'CrashLoopBackOff') return { kind: 'crashing', name, reason: `${name}: ${waiting}`, exitedAt: Date.parse(container.lastState?.terminated?.finishedAt ?? ''), restarts: container.restartCount ?? 0 };
  if (heldByPullLimit(container)) return undefined;
  if (waiting && REFUSED.has(waiting)) return { kind: 'refused', reason: `${name}: ${waiting}${PULLING.has(waiting) ? pulled(container) : told(waiting, container)}` };
  return undefined;
}

const ended = (pod: PodLike): boolean => pod.status?.phase === 'Succeeded' || pod.status?.phase === 'Failed';

function containersOf(pod: PodLike): { name: string; container: ContainerLike }[] {
  const name = pod.metadata?.name ?? 'pod';
  const main = pod.status?.containerStatuses ?? [];
  return [
    ...(pod.status?.initContainerStatuses ?? []).map((container) => ({ name: `${name} (init container ${container.name ?? 'unnamed'})`, container })),
    ...main.map((container) => ({ name: main.length > 1 ? `${name}/${container.name ?? 'unnamed'}` : name, container })),
  ];
}

export function podTroubles(pods: readonly unknown[]): Trouble[] {
  return (pods as PodLike[]).filter((pod) => !ended(pod)).flatMap((pod) => containersOf(pod).flatMap(({ name, container }) => {
    const trouble = troubleOf(name, container);
    return trouble ? [trouble] : [];
  }));
}

export interface PodWhy {
  line: string;
  previous?: Previous;
}

export interface Previous { pod: string; namespace: string; container: string; restarts: number }

interface EventLike {
  type?: string;
  reason?: string;
  message?: string;
  involvedObject?: { name?: string };
  lastTimestamp?: string;
  eventTime?: string;
  metadata?: { creationTimestamp?: string };
}

export const WARNINGS_SHOWN = 3;

const NEVER_STARTED = new Set(['StartError', 'ContainerCannotRun']);

const folded = (text: string | undefined): string => (text ?? '').replace(/\s+/g, ' ').trim();
const objects = <T>(list: readonly unknown[]): T[] => list.filter((item): item is T => item !== null && typeof item === 'object');
const isReady = (pod: PodLike): boolean => {
  const ready = (pod.status?.conditions ?? []).find((condition) => condition.type === 'Ready');
  if (ready) return ready.status === 'True';
  const containers = pod.status?.containerStatuses ?? [];
  return containers.length > 0 && containers.every((container) => container.ready === true);
};
const eventAt = (event: EventLike): number => Date.parse(event.lastTimestamp ?? event.eventTime ?? event.metadata?.creationTimestamp ?? '') || 0;

function endedWith(terminated: Terminated, said: string[]): string {
  const message = folded(terminated.message);
  if (message) said.push(message);
  return `exit code ${terminated.exitCode ?? 'unknown'}${terminated.reason ? ` (${terminated.reason})` : ''}${message ? `: ${message}` : ''}`;
}

function containerWhy(pod: { name: string; namespace?: string | undefined }, name: string, container: ContainerLike, said: string[], told: string): PodWhy | undefined {
  const parts: string[] = [];
  const waiting = container.state?.waiting;
  const waitingMessage = folded(waiting?.message);
  if (waiting?.reason && !told.includes(waitingMessage || `${name}: ${waiting.reason}`)) {
    if (waitingMessage) said.push(waitingMessage);
    parts.push(`waits in ${waiting.reason}${waitingMessage ? `: ${waitingMessage}` : ''}`);
  }
  const now = container.state?.terminated;
  const last = container.lastState?.terminated;
  if (now) parts.push(`ended with ${endedWith(now, said)}`);
  else if (last) parts.push(`last ended with ${endedWith(last, said)}`);
  if (parts.length === 0) return undefined;
  const line = `${name} ${parts.map((part, at) => (at === 0 ? part : `it ${part}`)).join('; ')}`;
  const ran = !now && last && !NEVER_STARTED.has(last.reason ?? '') && container.name && pod.namespace;
  return ran ? { line, previous: { pod: pod.name, namespace: pod.namespace!, container: container.name!, restarts: container.restartCount ?? 0 } } : { line };
}

function warningsOf(pod: string, events: readonly EventLike[], said: readonly string[]): string | undefined {
  const shown = new Set<string>();
  for (const event of [...events].sort((a, b) => eventAt(b) - eventAt(a))) {
    if (event.type !== 'Warning' || event.involvedObject?.name !== pod) continue;
    const message = folded(event.message);
    if (said.some((one) => one.includes(message) || message.includes(one))) continue;
    shown.add(`${event.reason ?? 'Warning'}: ${message}`);
    if (shown.size === WARNINGS_SHOWN) break;
  }
  return shown.size > 0 ? `${pod} was warned: ${[...shown].join('; ')}` : undefined;
}

export function whyPodsWait(pods: readonly unknown[], events: readonly unknown[], told: string): PodWhy[] {
  const warnings = objects<EventLike>(events);
  return objects<PodLike>(pods).filter((pod) => !pod.metadata?.deletionTimestamp && pod.status?.phase !== 'Succeeded' && !isReady(pod)).flatMap((pod) => {
    const name = pod.metadata?.name ?? 'pod';
    const said: string[] = [folded(told)].filter(Boolean);
    const containers = containersOf(pod).filter(({ container }) => container.ready !== true)
      .map(({ name: subject, container }) => containerWhy({ name, namespace: pod.metadata?.namespace }, subject, container, said, told))
      .filter((why): why is PodWhy => why !== undefined);
    const warned = warningsOf(name, warnings, said);
    return warned ? [...containers, { line: warned }] : containers;
  });
}

function stuck(name: string, container: ContainerLike, now: number): WorkloadStatus | undefined {
  const trouble = troubleOf(name, container);
  if (trouble) return { health: 'unhealthy', reason: trouble.reason };
  const lastRestart = Date.parse(container.lastState?.terminated?.finishedAt ?? '');
  const restartedLately = Number.isFinite(lastRestart) && now - lastRestart < RECENT_RESTART_MS;
  if ((container.restartCount ?? 0) >= RESTARTS_BEFORE_FAILING && !container.ready && restartedLately) {
    return { health: 'unhealthy', reason: `${name}: restarted ${container.restartCount} times` };
  }
  return undefined;
}

export function assessWorkload(podListJson: unknown, now: number = Date.now()): WorkloadStatus {
  const items = (podListJson as { items?: PodLike[] })?.items;
  if (!Array.isArray(items)) return { health: 'unknown', reason: '' };
  if (items.length === 0) return { health: 'starting', reason: 'no pods yet' };

  let starting = false;
  let held: string | undefined;
  let judged = false;

  for (const pod of items) {
    if (ended(pod)) continue;
    judged = true;

    for (const { name, container } of containersOf(pod)) {
      const failing = stuck(name, container, now);
      if (failing) return failing;
      if (held === undefined && heldByPullLimit(container)) held = `${name}: its image ${container.image ?? 'unnamed'} waits on the kubelet's own pull limit: pull QPS exceeded`;
    }

    const containers = pod.status?.containerStatuses ?? [];
    if (containers.length === 0 || containers.some((c) => !c.ready)) starting = true;
  }

  if (held !== undefined) return { health: 'starting', reason: held };
  if (starting) return { health: 'starting', reason: 'containers not ready yet' };
  if (!judged) return { health: 'starting', reason: 'no running workload yet' };
  return { health: 'healthy', reason: '' };
}

export function reconciledStatus(
  current: string,
  health: WorkloadHealth,
): 'running' | 'unhealthy' | undefined {
  if (current !== 'running' && current !== 'unhealthy') return undefined;
  if (health === 'unhealthy' && current !== 'unhealthy') return 'unhealthy';
  if (health === 'healthy' && current !== 'running') return 'running';
  return undefined;
}
