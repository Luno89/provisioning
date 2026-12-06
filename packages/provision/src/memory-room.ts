interface Asking { resources?: { requests?: { memory?: string } } }
interface PodSpecAsking { containers?: Asking[]; initContainers?: Asking[] }
interface Named { metadata?: { namespace?: string; name?: string } }

export interface NodeListed { status?: { allocatable?: { memory?: string } } }
export interface PodListed extends Named { spec?: PodSpecAsking; status?: { phase?: string } }
export interface PodUsage extends Named { containers?: Array<{ usage?: { memory?: string } }> }
export interface ManifestDoc extends Named {
  kind?: string;
  spec?: { strategy?: { type?: string; rollingUpdate?: { maxSurge?: number | string } }; template?: { spec?: PodSpecAsking } };
}

const UNITS: Readonly<Record<string, number>> = {
  '': 1, k: 1e3, M: 1e6, G: 1e9, T: 1e12, Ki: 1024, Mi: 1024 ** 2, Gi: 1024 ** 3, Ti: 1024 ** 4,
};
const QUANTITY = /^(\d+(?:\.\d+)?(?:e\d+)?)(Ki|Mi|Gi|Ti|k|M|G|T)?$/;
const ENDED = new Set(['Succeeded', 'Failed']);

export function memoryBytes(quantity: string): number {
  const found = QUANTITY.exec(quantity);
  if (!found) throw new Error(`"${quantity}" is not a size of memory Kubernetes writes`);
  return Number(found[1]) * UNITS[found[2] ?? '']!;
}

const asked = (container: Asking): number => {
  const memory = container.resources?.requests?.memory;
  return memory ? memoryBytes(memory) : 0;
};

export function podAsks(spec: PodSpecAsking | undefined): number {
  const running = (spec?.containers ?? []).reduce((sum, container) => sum + asked(container), 0);
  return Math.max(running, ...(spec?.initContainers ?? []).map(asked));
}

const keyOf = (item: Named): string => `${item.metadata?.namespace ?? ''}/${item.metadata?.name ?? ''}`;

export function unclaimedMemory(nodes: readonly NodeListed[], pods: readonly PodListed[], usage: readonly PodUsage[]): number {
  const allocatable = nodes.reduce((sum, node) => sum + memoryBytes(node.status?.allocatable?.memory ?? '0'), 0);
  const uses = new Map(usage.map((each) => [keyOf(each), (each.containers ?? []).reduce((sum, container) => sum + memoryBytes(container.usage?.memory ?? '0'), 0)]));
  const claimed = pods.filter((pod) => !ENDED.has(pod.status?.phase ?? '')).reduce((sum, pod) => sum + Math.max(podAsks(pod.spec), uses.get(keyOf(pod)) ?? 0), 0);
  return allocatable - claimed;
}

const startsBeside = (doc: ManifestDoc): boolean =>
  doc.kind === 'Deployment' && doc.spec?.strategy?.type !== 'Recreate' && Number(doc.spec?.strategy?.rollingUpdate?.maxSurge ?? 1) > 0;

export function sideBySideNeeds(manifest: readonly ManifestDoc[]): number {
  return manifest.filter((doc) => startsBeside(doc) || doc.kind === 'Job').reduce((sum, doc) => sum + podAsks(doc.spec?.template?.spec), 0);
}
