import { listAt, textAt } from '../../platform/lib/json-shapes.js';
import { removalHoldOf } from '../lib/app-namespace.js';

export interface OnCluster {
  namespaces: readonly unknown[];
  volumes: readonly unknown[];
  pods: readonly unknown[];
}

export interface Going {
  going: string[];
  never: string | undefined;
}

const CLEARED_BY_THE_CLUSTER = /^(?:orphan|foregroundDeletion|(?:[a-z0-9-]+\.)*(?:kubernetes|k8s|cattle)\.io\/\S+)$/;
const REMAINING = /([^\s,]+) in \d+ resource instances/g;

const nameOf = (item: unknown): string => textAt(item, 'metadata', 'name') ?? '';
const askedToGo = (item: unknown): boolean => textAt(item, 'metadata', 'deletionTimestamp') !== undefined;

function finalizersOn(namespace: unknown): string[] {
  const inside = listAt(namespace, 'status', 'conditions')
    .filter((condition) => textAt(condition, 'type') === 'NamespaceFinalizersRemaining' && textAt(condition, 'status') === 'True')
    .flatMap((condition) => [...(textAt(condition, 'message') ?? '').matchAll(REMAINING)].map((found) => found[1]!));
  const own = listAt(namespace, 'metadata', 'finalizers').filter((name) => typeof name === 'string');
  return [...inside, ...own];
}

export function goingOf(now: OnCluster, taken: (namespace: string) => boolean): Going {
  const mine = now.namespaces.filter((namespace) => taken(nameOf(namespace)));
  const leaving = mine.filter(askedToGo);
  const staying = new Set(mine.filter((namespace) => !askedToGo(namespace)).map(nameOf));
  const volumes = now.volumes.filter((volume) => {
    const claimedIn = textAt(volume, 'spec', 'claimRef', 'namespace') ?? '';
    if (!taken(claimedIn)) return false;
    return askedToGo(volume) || (textAt(volume, 'spec', 'persistentVolumeReclaimPolicy') !== 'Retain' && !staying.has(claimedIn));
  });
  const going = [
    ...leaving.map((namespace) => {
      const hold = removalHoldOf(namespace);
      return hold ? `${nameOf(namespace)} (${hold})` : nameOf(namespace);
    }),
    ...volumes.map((volume) => `persistentvolume/${nameOf(volume)}`),
  ];
  const podsLeft = now.pods.some((pod) => taken(textAt(pod, 'metadata', 'namespace') ?? ''));
  const held = leaving.flatMap((namespace) => {
    const by = finalizersOn(namespace).filter((name) => !CLEARED_BY_THE_CLUSTER.test(name));
    return by.length > 0 ? [`${nameOf(namespace)} is held by ${by.join(' and ')}`] : [];
  });
  return { going, never: podsLeft || held.length === 0 ? undefined : `${held.join(', ')}, and no pod of the test files is left that could let go` };
}
