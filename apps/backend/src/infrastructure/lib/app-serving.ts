export const SERVING_KINDS = 'services,endpointslices.discovery.k8s.io';

export type Serving = { state: 'serving' } | { state: 'waiting'; on: string } | { state: 'hopeless'; reason: string };

interface Item {
  kind?: string;
  metadata?: { name?: string; labels?: Record<string, string>; deletionTimestamp?: string };
  spec?: { type?: string; selector?: Record<string, string>; replicas?: number; template?: { metadata?: { labels?: Record<string, string> } } };
  endpoints?: { conditions?: { ready?: boolean } }[];
}

const SERVICE_NAME = 'kubernetes.io/service-name';
const WORKLOADS = new Set(['Deployment', 'StatefulSet', 'DaemonSet']);

const itemsOf = (listed: unknown): Item[] => ((listed as { items?: Item[] } | null)?.items ?? []).filter((item) => item && typeof item === 'object');

const selects = (selector: Record<string, string>, labels: Record<string, string> | undefined): boolean =>
  Object.entries(selector).every(([key, value]) => labels?.[key] === value);

const selectorLine = (selector: Record<string, string>): string => Object.entries(selector).map(([key, value]) => `${key}=${value}`).join(',');

const scaledToNothing = (workload: Item): boolean => workload.kind !== 'DaemonSet' && workload.spec?.replicas === 0;

export function servingOf(services: unknown, workloads: unknown): Serving {
  const items = itemsOf(services);
  const templates = itemsOf(workloads).filter((item) => WORKLOADS.has(item.kind ?? '') && !item.metadata?.deletionTimestamp);
  const waiting: string[] = [];
  for (const service of items.filter((item) => item.kind === 'Service')) {
    const selector = service.spec?.selector ?? {};
    if (service.spec?.type === 'ExternalName' || Object.keys(selector).length === 0) continue;
    const name = service.metadata?.name ?? '';
    const selected = templates.filter((workload) => selects(selector, workload.spec?.template?.metadata?.labels));
    if (selected.length === 0) return { state: 'hopeless', reason: `service/${name} selects none of the app's workloads (${selectorLine(selector)}), so nothing can serve it` };
    if (selected.every(scaledToNothing)) continue;
    const ready = items.some((slice) => slice.kind === 'EndpointSlice' && slice.metadata?.labels?.[SERVICE_NAME] === name
      && (slice.endpoints ?? []).some((endpoint) => endpoint.conditions?.ready !== false));
    if (!ready) waiting.push(`service/${name} has no ready endpoint yet`);
  }
  return waiting.length ? { state: 'waiting', on: waiting.join('; ') } : { state: 'serving' };
}
