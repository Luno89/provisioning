import type { ClusterWatch, Watch } from '../src/informer.js';

interface Scripted { kind?: string; metadata?: { name?: string; namespace?: string } }
export interface Snapshot { items: readonly unknown[] }

export interface ScriptedRollout extends ClusterWatch {
  listed: string[];
}

const KIND_OF_PLURAL: Readonly<Record<string, string>> = {
  deployments: 'Deployment', statefulsets: 'StatefulSet', daemonsets: 'DaemonSet', replicasets: 'ReplicaSet', jobs: 'Job', pods: 'Pod', nodes: 'Node', events: 'Event',
};

interface Asked { at: string; kind: string; namespace?: string }

const askedOf = (path: string): Asked => {
  const at = path.split('?')[0]!;
  const kind = KIND_OF_PLURAL[at.split('/').at(-1) ?? ''];
  if (!kind) throw new Error(`the scripted rollout answers only workload kinds, nodes and events, not ${path}`);
  const namespace = /\/namespaces\/([^/]+)\//.exec(at)?.[1];
  return namespace === undefined ? { at, kind } : { at, kind, namespace: decodeURIComponent(namespace) };
};

const keyOf = (item: Scripted): string => `${item.kind}/${item.metadata?.namespace ?? ''}/${item.metadata?.name}`;
const ofKind = (snapshot: Snapshot, asked: Asked): Scripted[] => (snapshot.items as Scripted[]).filter((item) => item.kind === asked.kind
  && (asked.namespace === undefined || item.metadata?.namespace === undefined || item.metadata.namespace === asked.namespace));

interface Open { asked: Asked; heard: (chunk: string) => void; stopped: boolean }

export function scriptedRollout(rounds: readonly (readonly Snapshot[])[]): ScriptedRollout {
  if (rounds.length === 0 || rounds.some((round) => round.length === 0)) throw new Error('each round of a scripted rollout starts with what is listed');
  const lists = new Map<string, number>();
  const listedIn = new Map<number, Set<string>>();
  const openIn = new Map<number, Open[]>();
  const roundOf = (at: number): readonly Snapshot[] => rounds[at] ?? [rounds.at(-1)!.at(-1)!];
  const count = (counts: Map<string, number>, path: string): number => {
    const at = counts.get(path) ?? 0;
    counts.set(path, at + 1);
    return at;
  };
  const push = (at: number): void => {
    const open = openIn.get(at) ?? [];
    const round = roundOf(at);
    for (let step = 1; step < round.length; step += 1) {
      const before = round[step - 1]!;
      const after = round[step]!;
      for (const watch of open) {
        if (watch.stopped) continue;
        const was = new Map(ofKind(before, watch.asked).map((item) => [keyOf(item), JSON.stringify(item)]));
        const now = ofKind(after, watch.asked);
        for (const item of now) {
          const seen = was.get(keyOf(item));
          if (seen !== JSON.stringify(item)) watch.heard(`${JSON.stringify({ type: seen === undefined ? 'ADDED' : 'MODIFIED', object: item })}\n`);
        }
        const kept = new Set(now.map(keyOf));
        for (const item of ofKind(before, watch.asked)) if (!kept.has(keyOf(item))) watch.heard(`${JSON.stringify({ type: 'DELETED', object: item })}\n`);
      }
    }
  };
  const listed: string[] = [];
  return {
    listed,
    kubectl: async (args) => {
      const path = args[0] === 'get' && args[1]?.startsWith('--raw=') ? args[1].slice('--raw='.length) : undefined;
      if (!path) throw new Error(`the scripted rollout answers only raw lists, not kubectl ${args.join(' ')}`);
      listed.push(path);
      const asked = askedOf(path);
      const at = count(lists, asked.at);
      listedIn.set(at, (listedIn.get(at) ?? new Set()).add(asked.at));
      return JSON.stringify({ metadata: { resourceVersion: '1' }, items: ofKind(roundOf(at)[0]!, asked) });
    },
    watch: async (path, heard): Promise<Watch> => {
      const asked = askedOf(path);
      const at = (lists.get(asked.at) ?? 0) - 1;
      const open: Open = { asked, heard, stopped: false };
      const all = [...(openIn.get(at) ?? []), open];
      openIn.set(at, all);
      let ended: (end: { code: number; stderr: string }) => void = () => undefined;
      const promised = new Promise<{ code: number; stderr: string }>((resolve) => { ended = resolve; });
      if (all.length === listedIn.get(at)?.size) queueMicrotask(() => push(at));
      return { stop: () => { open.stopped = true; ended({ code: -1, stderr: '' }); }, ended: promised };
    },
  };
}
