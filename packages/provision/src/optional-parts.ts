import { waitsForRoom } from './rollout.js';
import { assessWorkload } from './workload-health.js';

export const RUNS_WITHOUT_LABEL = 'koala.app/runs-without';

interface Labelled { kind?: string; metadata?: { labels?: Record<string, string>; deletionTimestamp?: string } }

const partOf = (item: unknown): string | undefined => (item as Labelled | null)?.metadata?.labels?.[RUNS_WITHOUT_LABEL];
const itemsOf = (listed: unknown): unknown[] => {
  const items = (listed as { items?: unknown } | null | undefined)?.items;
  return Array.isArray(items) ? items : [];
};

export function withoutParts<T>(listed: T): T {
  const items = itemsOf(listed);
  return items.some(partOf) ? { ...listed, items: items.filter((item) => partOf(item) === undefined) } : listed;
}

export function partsWhy(listed: unknown): string {
  const labelled = itemsOf(listed).filter((item) => partOf(item) !== undefined) as Labelled[];
  return [...new Set(labelled.map(partOf))].flatMap((part) => {
    const pods = labelled.filter((item) => partOf(item) === part && item.kind === 'Pod' && !item.metadata?.deletionTimestamp);
    const { health, reason } = assessWorkload({ items: pods });
    if (health === 'healthy') return [];
    const name = part?.replace(/-/g, ' ');
    const room = pods.map(waitsForRoom).find((why) => why !== undefined);
    return [room || health === 'unhealthy' ? `${name} is not running: ${room ?? reason}` : `${name} is still starting: ${reason}`];
  }).join('\n');
}
