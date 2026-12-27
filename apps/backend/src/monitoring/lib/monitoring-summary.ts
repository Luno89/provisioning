import type { Pressure } from './monitoring-questions.js';

export type HealthState = 'ok' | 'warning' | 'down' | 'unreachable' | 'installing' | 'stopped' | 'offline';

export const STATE_ORDER: Record<HealthState, number> = { down: 0, unreachable: 1, warning: 2, installing: 3, offline: 4, stopped: 5, ok: 6 };

export const NEARLY_FULL = 0.9;
export const MANY_ERRORS = 0.05;

export interface AppNumbers {
  probed?: number | undefined;
  up?: number | undefined;
  responseSeconds?: number | undefined;
  podsRunning?: number | undefined;
  podsBroken?: number | undefined;
  memoryBytes?: number | undefined;
  memoryLimitBytes?: number | undefined;
  cpuCores?: number | undefined;
  cpuLimitCores?: number | undefined;
  volumeShare?: number | undefined;
  requestsPerSecond?: number | undefined;
  errorShare?: number | undefined;
  uptimeDay?: number | undefined;
  uptimeWeek?: number | undefined;
  uptimeKept?: number | undefined;
  restartsDay?: number | undefined;
}

export interface ClusterNumbers {
  nodes?: number | undefined;
  nodesNotReady?: number | undefined;
  cpuShare?: number | undefined;
  memoryShare?: number | undefined;
  diskShare?: number | undefined;
  podsWaiting?: number | undefined;
  podsBroken?: number | undefined;
  pressure?: Pressure[] | undefined;
  pressureDay?: Pressure[] | undefined;
  evictedDay?: Evicted[] | undefined;
}

export interface Evicted {
  namespace: string;
  pods: number;
}

const PRESSED_FOR: Record<Pressure, string> = {
  DiskPressure: 'low on disk',
  MemoryPressure: 'low on memory',
  PIDPressure: 'running out of processes',
};

export const pressureReason = (pressure: Pressure): string => `the machine is ${PRESSED_FOR[pressure]}; Kubernetes is evicting pods`;

function evictedLine(evicted: Evicted[] | undefined, pressed: Pressure[] | undefined): string {
  if (!evicted) return 'Evictions in the last day are not measured.';
  const pods = evicted.reduce((sum, entry) => sum + entry.pods, 0);
  if (pods === 0) return 'No pods were evicted in the last day.';
  const where = [...evicted].sort((a, b) => b.pods - a.pods || a.namespace.localeCompare(b.namespace)).map((entry) => `${entry.namespace} (${entry.pods})`);
  const places = where.length === 1 ? where[0] : `${where.slice(0, -1).join(', ')} and ${where[where.length - 1]}`;
  const why = pressed?.length
    ? `, because the machine was ${pressed.map((pressure) => PRESSED_FOR[pressure]).join(' and ')}`
    : '; why was not measured, as no pressure on the machine was seen then';
  return `${pods} pod${pods === 1 ? ' was' : 's were'} evicted in the last day, in ${places}${why}.`;
}

export interface Verdict {
  state: HealthState;
  reasons: string[];
}

export const share = (part: number | undefined, whole: number | undefined): number | undefined =>
  part === undefined || !whole ? undefined : part / whole;

export const percent = (value: number): string => `${Math.round(value * 100)}%`;

export function seconds(value: number): string {
  return value < 1 ? `${Math.round(value * 1000)} ms` : `${value.toFixed(value < 10 ? 1 : 0)} s`;
}

export function bytes(value: number): string {
  const units = ['B', 'KB', 'MB', 'GB', 'TB'];
  let size = value;
  let unit = 0;
  while (size >= 1024 && unit < units.length - 1) { size /= 1024; unit += 1; }
  return `${size.toFixed(size < 10 && unit > 0 ? 1 : 0)} ${units[unit]}`;
}

export const isUp = (n: AppNumbers): boolean | undefined => {
  if ((n.probed ?? 0) > 0) return n.up === undefined ? undefined : n.up >= 1;
  if (n.podsRunning === undefined && n.podsBroken === undefined) return undefined;
  return (n.podsRunning ?? 0) > 0 && (n.podsBroken ?? 0) === 0;
};

export function appVerdict(n: AppNumbers, firing: readonly string[], partWhy = ''): Verdict {
  const reasons: string[] = partWhy ? [partWhy] : [];
  const up = isUp(partWhy ? { ...n, podsBroken: 0 } : n);
  if (up === false) reasons.push((n.probed ?? 0) > 0 ? 'it does not answer' : 'nothing of it is running');
  if ((n.podsBroken ?? 0) > 0) reasons.push('a container keeps failing to start');
  const memory = share(n.memoryBytes, n.memoryLimitBytes);
  if (memory !== undefined && memory >= NEARLY_FULL) reasons.push(`memory is at ${percent(memory)} of its limit`);
  const cpu = share(n.cpuCores, n.cpuLimitCores);
  if (cpu !== undefined && cpu >= NEARLY_FULL) reasons.push(`CPU is at ${percent(cpu)} of its limit`);
  if (n.volumeShare !== undefined && n.volumeShare >= NEARLY_FULL) reasons.push(`a volume is ${percent(n.volumeShare)} full`);
  if (n.errorShare !== undefined && n.errorShare >= MANY_ERRORS) reasons.push(`${percent(n.errorShare)} of requests fail`);
  if ((n.restartsDay ?? 0) >= 1) reasons.push(`it restarted ${Math.round(n.restartsDay!)} time${Math.round(n.restartsDay!) === 1 ? '' : 's'} in the last day`);
  reasons.push(...firing.filter((summary) => !reasons.includes(summary)));
  const down = up === false || (!partWhy && (n.podsBroken ?? 0) > 0);
  return { state: down ? 'down' : reasons.length > 0 ? 'warning' : 'ok', reasons };
}

export function clusterVerdict(n: ClusterNumbers, firing: readonly string[], onPool = false): Verdict {
  const reasons: string[] = [];
  if ((n.nodesNotReady ?? 0) > 0) reasons.push(`${n.nodesNotReady} of ${n.nodes ?? '?'} machines are not ready`);
  reasons.push(...(n.pressure ?? []).map(pressureReason));
  if (n.diskShare !== undefined && n.diskShare >= NEARLY_FULL) reasons.push(onPool ? `${percent(n.diskShare)} of its place's storage is claimed` : `the disk is ${percent(n.diskShare)} full`);
  if (n.memoryShare !== undefined && n.memoryShare >= NEARLY_FULL) reasons.push(`memory is ${percent(n.memoryShare)} used`);
  if (n.cpuShare !== undefined && n.cpuShare >= NEARLY_FULL) reasons.push(`CPU is ${percent(n.cpuShare)} busy`);
  if ((n.podsBroken ?? 0) > 0) reasons.push(`${n.podsBroken} container${n.podsBroken === 1 ? '' : 's'} keep failing to start`);
  reasons.push(...firing.filter((summary) => !reasons.includes(summary)));
  const down = n.nodes !== undefined && n.nodes > 0 && (n.nodesNotReady ?? 0) >= n.nodes;
  return { state: down ? 'down' : reasons.length > 0 ? 'warning' : 'ok', reasons };
}

export const STATE_WORDS: Record<HealthState, string> = {
  ok: 'healthy',
  warning: 'needs attention',
  down: 'down',
  unreachable: 'cannot be reached',
  installing: 'getting its monitoring',
  stopped: 'stopped until something runs on it',
  offline: 'offline; what needs it waits for its machine to come online',
};

export function appLines(name: string, verdict: Verdict, n: AppNumbers, keptDays: number): string[] {
  const lines = [`${name} is ${STATE_WORDS[verdict.state]}${verdict.reasons.length ? `: ${verdict.reasons.join('; ')}` : ''}.`];
  if (verdict.state === 'unreachable' || verdict.state === 'installing' || verdict.state === 'stopped' || verdict.state === 'offline') return lines;
  const uptime = [
    n.uptimeDay !== undefined ? `${percent(n.uptimeDay)} over the last day` : undefined,
    n.uptimeWeek !== undefined ? `${percent(n.uptimeWeek)} over the last week` : undefined,
    n.uptimeKept !== undefined ? `${percent(n.uptimeKept)} over the ${keptDays} days kept` : undefined,
  ].filter(Boolean);
  lines.push(uptime.length ? `Up ${uptime.join(', ')}.` : 'It has no probe, so its uptime is not measured; it is judged by whether its containers run.');
  if (n.responseSeconds !== undefined) lines.push(`It answers in ${seconds(n.responseSeconds)}.`);
  if (n.requestsPerSecond !== undefined) {
    lines.push(`It serves ${n.requestsPerSecond < 0.1 ? 'under 0.1' : n.requestsPerSecond.toFixed(1)} requests a second${n.errorShare !== undefined ? `, ${percent(n.errorShare)} of them failing` : ''}.`);
  } else {
    lines.push('Its requests are not counted on this cluster yet.');
  }
  const memory = share(n.memoryBytes, n.memoryLimitBytes);
  if (n.memoryBytes !== undefined) lines.push(`Memory: ${bytes(n.memoryBytes)}${memory !== undefined ? ` (${percent(memory)} of its ${bytes(n.memoryLimitBytes!)} limit)` : ', with no limit set'}.`);
  const cpu = share(n.cpuCores, n.cpuLimitCores);
  if (n.cpuCores !== undefined) lines.push(`CPU: ${n.cpuCores.toFixed(2)} cores${cpu !== undefined ? ` (${percent(cpu)} of its limit)` : ''}.`);
  if (n.volumeShare !== undefined) lines.push(`Its fullest volume is ${percent(n.volumeShare)} full.`);
  if (n.restartsDay !== undefined) lines.push(`Restarts in the last day: ${Math.round(n.restartsDay)}.`);
  return lines;
}

export function clusterLines(name: string, verdict: Verdict, n: ClusterNumbers, onPool = false): string[] {
  const lines = [`${name} is ${STATE_WORDS[verdict.state]}${verdict.reasons.length ? `: ${verdict.reasons.join('; ')}` : ''}.`];
  if (verdict.state === 'unreachable' || verdict.state === 'installing' || verdict.state === 'stopped' || verdict.state === 'offline') return lines;
  if (n.nodes !== undefined) lines.push(`${n.nodes} machine${n.nodes === 1 ? '' : 's'}${n.nodesNotReady ? `, ${n.nodesNotReady} not ready` : ''}.`);
  const used = [
    n.cpuShare !== undefined ? `CPU ${percent(n.cpuShare)}` : undefined,
    n.memoryShare !== undefined ? `memory ${percent(n.memoryShare)}` : undefined,
    n.diskShare !== undefined ? `${onPool ? 'storage claimed' : 'disk'} ${percent(n.diskShare)}` : undefined,
  ].filter(Boolean);
  if (used.length) lines.push(onPool ? `In use of its place on Koala's servers: ${used.join(', ')}.` : `In use: ${used.join(', ')}.`);
  if (n.podsWaiting) lines.push(`${n.podsWaiting} pod${n.podsWaiting === 1 ? ' is' : 's are'} waiting to run.`);
  lines.push(evictedLine(n.evictedDay, n.pressureDay));
  return lines;
}

export const worstFirst = <T extends { state: HealthState; name: string }>(items: T[]): T[] =>
  [...items].sort((a, b) => STATE_ORDER[a.state] - STATE_ORDER[b.state] || a.name.localeCompare(b.name));

export const MANY_MODEL_ERRORS = 0.2;

export interface KoalaNumbers {
  reporting?: number | undefined;
  requestsPerSecond?: number | undefined;
  requestErrorShare?: number | undefined;
  requestSeconds?: number | undefined;
  modelCallsPerMinute?: number | undefined;
  modelErrorShare?: number | undefined;
  modelSeconds?: number | undefined;
  modelQueued?: number | undefined;
  workflowsStartedHour?: number | undefined;
  activityFailuresHour?: number | undefined;
  workFailuresDay?: number | undefined;
}

const count = (value: number, one: string, many: string): string => `${Math.round(value)} ${Math.round(value) === 1 ? one : many}`;

export function koalaVerdict(n: KoalaNumbers, services: readonly string[]): Verdict {
  const reasons: string[] = [];
  if (services.length === 0) reasons.push('no part of Koala is reporting');
  if (n.requestErrorShare !== undefined && n.requestErrorShare >= MANY_ERRORS) reasons.push(`${percent(n.requestErrorShare)} of its requests fail`);
  if (n.modelErrorShare !== undefined && n.modelErrorShare >= MANY_MODEL_ERRORS) reasons.push(`${percent(n.modelErrorShare)} of its model calls fail`);
  if ((n.workFailuresDay ?? 0) >= 1) reasons.push(`${count(n.workFailuresDay!, 'piece', 'pieces')} of work failed in the last day`);
  return { state: services.length === 0 ? 'down' : reasons.length > 0 ? 'warning' : 'ok', reasons };
}

export function koalaLines(verdict: Verdict, n: KoalaNumbers, services: readonly string[]): string[] {
  const lines = [`Koala is ${STATE_WORDS[verdict.state]}${verdict.reasons.length ? `: ${verdict.reasons.join('; ')}` : ''}.`];
  if (verdict.state === 'unreachable' || verdict.state === 'installing' || verdict.state === 'stopped' || verdict.state === 'offline') return lines;
  lines.push(services.length ? `${count(services.length, 'process reports', 'processes report')}: ${[...services].sort().join(', ')}.` : 'Nothing of Koala reports to its collector.');
  if (n.requestsPerSecond !== undefined) {
    const failing = n.requestErrorShare !== undefined ? `, ${percent(n.requestErrorShare)} of them failing` : '';
    const taking = n.requestSeconds !== undefined ? `, answering within ${seconds(n.requestSeconds)}` : '';
    lines.push(`It serves ${n.requestsPerSecond < 0.1 ? 'under 0.1' : n.requestsPerSecond.toFixed(1)} requests a second${failing}${taking}.`);
  } else {
    lines.push('No requests have been measured yet.');
  }
  if (n.modelCallsPerMinute !== undefined) {
    const failing = n.modelErrorShare !== undefined ? `, ${percent(n.modelErrorShare)} failing` : '';
    const taking = n.modelSeconds !== undefined ? `, answered within ${seconds(n.modelSeconds)}` : '';
    const waiting = n.modelQueued ? `, ${count(n.modelQueued, 'call waits', 'calls wait')} for a turn` : '';
    lines.push(`Models: ${n.modelCallsPerMinute < 0.1 ? 'under 0.1' : n.modelCallsPerMinute.toFixed(1)} calls a minute${failing}${taking}${waiting}.`);
  } else {
    lines.push('No model calls have been measured yet.');
  }
  const work = [
    n.workflowsStartedHour !== undefined ? `${count(n.workflowsStartedHour, 'workflow', 'workflows')} started in the last hour` : undefined,
    n.activityFailuresHour !== undefined ? `${count(n.activityFailuresHour, 'activity', 'activities')} failed in the last hour` : undefined,
    n.workFailuresDay !== undefined ? `${count(n.workFailuresDay, 'piece', 'pieces')} of work failed in the last day` : undefined,
  ].filter(Boolean);
  if (work.length) lines.push(`Work: ${work.join(', ')}.`);
  return lines;
}
