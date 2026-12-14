import { logTail, type ChartCluster } from './chart.js';
import { podsOfWorkload } from './rollout.js';
import { whyPodsWait, type Previous } from './workload-health.js';

export type PreviousLog = (previous: Previous) => Promise<string>;

export function previousLogs(cluster: Pick<ChartCluster, 'kubectl'>): PreviousLog {
  const logs = new Map<string, Promise<string>>();
  return ({ pod, namespace, container, restarts }) => {
    const key = `${namespace}/${pod}/${container}/${restarts}`;
    const read = logs.get(key) ?? logTail(cluster, ['logs', pod, '-n', namespace, '-c', container, '--previous'], ' before it last ended');
    logs.set(key, read);
    return read;
  };
}

const kindOf = (item: unknown): string | undefined => (item !== null && typeof item === 'object' ? (item as { kind?: string }).kind : undefined);

export function podsWhy(items: readonly unknown[], told: string, logOf: PreviousLog, workload?: string): string | Promise<string> {
  const pods = workload ? podsOfWorkload(items, workload) : items.filter((item) => kindOf(item) === 'Pod');
  const whys = whyPodsWait(pods, items.filter((item) => kindOf(item) === 'Event'), told);
  if (!whys.some((one) => one.previous)) return whys.map((one) => one.line).join('\n');
  return Promise.all(whys.map(async (one) => `${one.line}${one.previous ? await logOf(one.previous) : ''}`)).then((lines) => lines.join('\n'));
}

export const withWhy = (line: string, why: string): string => (why ? `${line}\n${why}` : line);
