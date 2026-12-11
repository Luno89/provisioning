import { ApplicationFailure } from '@temporalio/common';
import { Hopeless, until, type Judged, type Source } from '@koala/engine-core/until';
import { informers, rolledOut, rolloutAcross, rolloutOfOne, stuckHook, workloadResources, type CrashTries, type Item, type Listed, type Rollout } from '@koala/provision';
import type { ClusterAccess, ExecuteOptions, Target } from '../infrastructure/index.js';
import type { ClusterSteps } from './cluster-steps.js';

type Watching = { access: Pick<ClusterAccess, 'chartCluster'> };

export class CannotRollOut extends Error {
  constructor(readonly what: string, readonly why: string) {
    super(`${what} cannot finish: ${why}`);
    this.name = 'CannotRollOut';
  }
}

export interface Watched {
  what: string;
  reach: Target;
  namespaces: readonly string[];
  log?: ((line: string) => void) | undefined;
}

export interface RolloutWatched extends Watched {
  workload?: string | undefined;
  beat?: ((detail?: unknown) => void) | undefined;
}

const UNWATCHED = 'what it made could not be watched';

const resourcesOf = (namespaces: readonly string[]) => namespaces.flatMap((namespace) => workloadResources(namespace, ''));

function byNamespace(listed: Listed): Listed[] {
  const lists = new Map<string, Item[]>();
  for (const item of listed.items) {
    const namespace = item.metadata?.namespace ?? '';
    lists.set(namespace, [...(lists.get(namespace) ?? []), item]);
  }
  return [...lists.values()].map((items) => ({ items }));
}

type Applied = { done: true } | { failed: unknown };
interface Applying { listed?: Listed; unwatched?: string; applied?: Applied }

const whileApplying = (watching: Source<Listed>, applying: Promise<Applied>): Source<Applying> => (listener) => {
  let seen: Applying = {};
  let open = true;
  const said = (more: Applying): void => {
    if (!open) return;
    seen = { ...seen, ...more };
    listener.change(seen);
  };
  const subscription = watching({ change: (listed) => said({ listed, unwatched: '' }), broke: (why) => said({ unwatched: why }) });
  void applying.then((applied) => said({ applied }));
  return {
    close: () => {
      open = false;
      subscription.close();
    },
  };
};

export async function applyWatched(
  steps: Watching & Pick<ClusterSteps, 'infra'>,
  stack: string,
  options: Omit<ExecuteOptions, 'signal'>,
  watched: Watched & { signal?: AbortSignal | undefined },
): Promise<void> {
  const since = Date.now();
  const tries: CrashTries = {};
  const stop = new AbortController();
  const stopWith = () => stop.abort(watched.signal?.reason);
  if (watched.signal?.aborted) stopWith();
  watched.signal?.addEventListener('abort', stopWith, { once: true });
  const applying: Promise<Applied> = steps.infra.deploy(stack, { ...options, signal: stop.signal })
    .then(() => ({ done: true as const }), (failed: unknown) => ({ failed }));
  const cluster = steps.access.chartCluster(watched.reach);
  let stuck: string | undefined;
  const judge = (seen: Applying): Judged<true> => {
    if (seen.applied && 'failed' in seen.applied) throw seen.applied.failed;
    if (seen.applied) return { done: true };
    if (seen.unwatched) return { waiting: `what ${watched.what} made could not be watched while it applies: ${seen.unwatched}` };
    if (!seen.listed) return { waiting: '' };
    const lists = byNamespace(seen.listed);
    const rollout = rolloutAcross(lists, tries);
    stuck = lists.map((listed) => stuckHook(listed, since, tries)).find((reason) => reason !== undefined)
      ?? (rollout.state === 'hopeless' ? rollout.reason : undefined);
    return stuck ? { hopeless: stuck } : { waiting: '' };
  };
  try {
    await until(`what ${watched.what} made`, whileApplying(informers(cluster, resourcesOf(watched.namespaces)), applying), judge, (line) => {
      if (line) watched.log?.(line);
    });
  } catch (err) {
    if (!(err instanceof Hopeless) || stuck === undefined) throw err;
    stop.abort(new Error(stuck));
    await applying;
    throw new CannotRollOut(watched.what, stuck);
  } finally {
    watched.signal?.removeEventListener('abort', stopWith);
  }
}

export async function untilRolledOut(steps: Watching, watched: RolloutWatched): Promise<void> {
  const tries: CrashTries = {};
  let refused: string | undefined;
  const judge = (listed: Listed): Judged<true> => {
    watched.beat?.(watched.workload ?? watched.what);
    const rollout: Rollout = watched.workload ? rolloutOfOne(listed, watched.workload, tries) : rolloutAcross(byNamespace(listed), tries, { none: 'done' });
    if (rollout.state === 'done') return { done: true };
    if (rollout.state === 'hopeless') {
      refused = rollout.reason;
      return { hopeless: rollout.reason };
    }
    return { waiting: `${watched.what} waits: ${rollout.waiting}` };
  };
  try {
    await rolledOut(steps.access.chartCluster(watched.reach), UNWATCHED, resourcesOf(watched.namespaces), judge, (line) => watched.log?.(line));
  } catch (err) {
    if (!(err instanceof Hopeless)) throw err;
    throw new CannotRollOut(watched.what, refused ?? err.message);
  }
}

export function finalWhenCannotRollOut(err: unknown): never {
  if (err instanceof CannotRollOut) throw ApplicationFailure.nonRetryable(`${err.what} cannot become ready: ${err.why}`, 'CannotRollOut');
  throw err;
}
