import { inject } from 'vitest';
import { until, type Judge, type Judged, type Source, type Subscription } from '@koala/engine-core/until';
import type { Followed } from '@koala/engine-core/processes';
import { assessWorkload, informers, localCommands, rolloutOfOne, workloadResources, type ClusterWatch, type CrashTries, type Item, type Listed, type Resource } from '@koala/provision';
import { k3sContainer, type K3sPlace } from '@koala/environments/k3s';
import { nodeStreams } from '../../platform/index.js';

export type Ending = Source<never>;

const quiet = { line: () => undefined };

const messageOf = (err: unknown): string => (err instanceof Error ? err.message : String(err));

export function endedBy<T>(source: Source<T>, endings: readonly Ending[]): Source<T> {
  return (listener) => {
    let over = false;
    const subscriptions: Subscription[] = [];
    const close = (): void => {
      over = true;
      for (const subscription of subscriptions.splice(0)) subscription.close();
    };
    const broke = (why: string): void => {
      if (over) return;
      close();
      listener.broke(why);
    };
    for (const ending of endings) subscriptions.push(ending({ change: () => undefined, broke }));
    if (!over) subscriptions.push(source({ change: (state) => { if (!over) listener.change(state); }, broke }));
    if (over) close();
    return { close };
  };
}

export const containerEnding = (place: K3sPlace): Ending => (listener) => {
  let closed = false;
  let events: Followed | undefined;
  const ended = (why: string): void => {
    if (closed) return;
    closed = true;
    events?.stop();
    listener.broke(why);
  };
  const said = (chunk: string): void => {
    const action = chunk.trim().split('\n')[0];
    if (action) ended(`k3s's container ${place.name} said ${action}`);
  };
  events = nodeStreams.follow({ command: 'docker', args: ['events', '--filter', `container=${place.name}`, '--filter', 'event=die', '--filter', 'event=destroy', '--format', '{{.Action}}'] }, said);
  void events.ended.then(({ code, stderr }) => ended(`docker events for k3s's container ${place.name} ended with ${code}${stderr.trim() ? `: ${stderr.trim()}` : ''}`));
  void k3sContainer(place).ended({ commands: localCommands(process.env) }, quiet).then((why) => { if (why) ended(why); }, (err: unknown) => ended(messageOf(err)));
  return { close: () => { closed = true; events?.stop(); } };
};

export const sharedK3sEnding = (): Ending => containerEnding(inject('k3s').place);

const named = (listed: Listed, kind: string, name: string): Item | undefined =>
  listed.items.find((item) => item.kind?.toLowerCase() === kind && item.metadata?.name === name);

const ENDED = new Set(['Succeeded', 'Failed']);

type Absent = 'final' | 'not made yet';

function judgedRollout(namespace: string, workload: string, absent: Absent, tries: CrashTries): (listed: Listed) => Judged<true> {
  const [kind = '', name = ''] = workload.split('/');
  return (listed) => {
    const found = named(listed, kind, name);
    if (!found) return absent === 'final' ? { hopeless: `${workload} is not in ${namespace}, and what applies it has returned, so it never will be` } : { waiting: `${workload} is not made yet` };
    if (kind === 'pod') {
      const phase = (found as { status?: { phase?: string } }).status?.phase ?? '';
      if (ENDED.has(phase)) return { hopeless: `${workload} has ended ${phase}` };
      const health = assessWorkload({ items: [found] });
      if (health.health === 'unhealthy') return { hopeless: `${workload} cannot become ready: ${health.reason}` };
      return health.health === 'healthy' ? { done: true } : { waiting: health.reason };
    }
    const rollout = rolloutOfOne(listed, workload, tries);
    if (rollout.state === 'hopeless') return { hopeless: `${workload} cannot become ready: ${rollout.reason}` };
    return rollout.state === 'done' ? { done: true } : { waiting: rollout.waiting };
  };
}

const watched = (cluster: ClusterWatch, namespace: string, workload: string, absent: Absent, ending: Ending, say?: (waiting: string) => void): Promise<true> =>
  until(`${workload} in ${namespace} to be ready`, endedBy(informers(cluster, workloadResources(namespace, '')), [ending]), judgedRollout(namespace, workload, absent, {}), say);

export async function untilRolledOut(cluster: ClusterWatch, namespace: string, workload: string, ending: Ending = sharedK3sEnding()): Promise<void> {
  await watched(cluster, namespace, workload, 'final', ending);
}

export async function untilMadeAndRolledOut(cluster: ClusterWatch, namespace: string, workload: string, ending: Ending, say?: (waiting: string) => void): Promise<void> {
  await watched(cluster, namespace, workload, 'not made yet', ending, say);
}

export const untilListed = <R>(cluster: ClusterWatch, what: string, resources: readonly Resource[], judge: Judge<Listed, R>, ending: Ending = sharedK3sEnding()): Promise<R> =>
  until(what, endedBy(informers(cluster, resources), [ending]), judge);

interface Crd { status?: { conditions?: { type?: string; status?: string }[] } }

export function crdsEstablished(names: readonly string[]): Judge<Listed, true> {
  return (listed) => {
    const absent = names.filter((name) => !listed.items.some((item) => item.metadata?.name === name));
    if (absent.length > 0) return { hopeless: `${absent.join(', ')} not there, and what applies them has returned, so they never will be` };
    const unsettled = names.filter((name) => !(listed.items.find((item) => item.metadata?.name === name) as Crd).status?.conditions?.some((condition) => condition.type === 'Established' && condition.status === 'True'));
    return unsettled.length === 0 ? { done: true } : { waiting: `${unsettled.join(', ')} not established yet` };
  };
}

export const CRDS: Resource = { kind: 'CustomResourceDefinition', path: '/apis/apiextensions.k8s.io/v1/customresourcedefinitions' };

export function knocked(name: string, namespace: string, logs: () => Promise<string>): Judge<Listed, true> {
  return async (listed) => {
    const pod = listed.items.find((item) => item.kind === 'Pod' && item.metadata?.name === name) as { status?: { phase?: string; reason?: string; message?: string } } | undefined;
    if (!pod) return { hopeless: `pod/${name} is not in ${namespace}, and it was created before the wait began` };
    const phase = pod.status?.phase ?? '';
    if (phase === 'Failed') return { hopeless: `pod/${name} failed${pod.status?.reason ? ` (${pod.status.reason})` : ''}: ${(await logs()).trim() || pod.status?.message || 'it printed nothing'}` };
    return phase === 'Succeeded' ? { done: true } : { waiting: `it is ${phase || 'not scheduled'}` };
  };
}
