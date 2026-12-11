import { DEPENDENCIES, temporaryStatus, type DependencyId, type DependencyState } from './dependencies.js';

export const READINESS_NEEDS = ['mongo', 'temporal', 'cluster'] as const satisfies readonly DependencyId[];

export type Unready =
  | { dependency: DependencyId; name: string; state: 'unchecked' }
  | { dependency: DependencyId; name: string; state: 'down' | 'refused'; since: string };

export interface OffNeed { dependency: DependencyId; name: string; reason: string }

export interface Readiness { ready: boolean; waitingOn: Unready[]; off: OffNeed[] }

export type OffNeeds = Partial<Record<DependencyId, string>>;

export interface MeasuredStates {
  uses(dependency: DependencyId): boolean;
  measured(dependency: DependencyId): boolean;
  stateOf(dependency: DependencyId): DependencyState;
}

export function readinessOf(states: MeasuredStates, off: OffNeeds = {}, needs: readonly DependencyId[] = READINESS_NEEDS): Readiness {
  const waitingOn = needs.filter((dependency) => states.uses(dependency)).flatMap((dependency): Unready[] => {
    const name = DEPENDENCIES[dependency].name;
    if (!states.measured(dependency)) return [{ dependency, name, state: 'unchecked' }];
    const state = states.stateOf(dependency);
    return state.state === 'answering' ? [] : [{ dependency, name, state: state.state, since: state.since }];
  });
  const offNeeds = needs.filter((dependency) => !states.uses(dependency)).flatMap((dependency): OffNeed[] => {
    const reason = off[dependency];
    return reason ? [{ dependency, name: DEPENDENCIES[dependency].name, reason }] : [];
  });
  return { ready: waitingOn.length === 0, waitingOn, off: offNeeds };
}

export type ReadinessVerdict =
  | { state: 'ready' }
  | { state: 'waiting'; on: string }
  | { state: 'hopeless'; reason: string };

const lineOf = (unready: Unready): string =>
  unready.state === 'unchecked' ? `${unready.name}, not checked yet` : `${unready.name}, ${unready.state === 'refused' ? 'refused' : 'down'} since ${unready.since}`;

type Read = { said: { ready?: unknown; waitingOn?: unknown } | null } | { unreadable: string };

const readOf = (body: string): Read => {
  try {
    return { said: JSON.parse(body) as { ready?: unknown; waitingOn?: unknown } | null };
  } catch (err) {
    return { unreadable: err instanceof Error ? err.message : String(err) };
  }
};

export function readinessVerdict(status: number, body: string): ReadinessVerdict {
  const read = readOf(body);
  const said = 'said' in read ? read.said : null;
  if (status === 200 && said?.ready === true) return { state: 'ready' };
  if (status === 503 && said?.ready === false && Array.isArray(said.waitingOn)) {
    const unready = said.waitingOn as Unready[];
    const refused = unready.filter((one) => one.state === 'refused');
    if (refused.length) return { state: 'hopeless', reason: `it will not retry ${refused.map(lineOf).join('; ')}` };
    return { state: 'waiting', on: unready.map(lineOf).join('; ') };
  }
  if (status === 503 && said?.ready === false) return { state: 'waiting', on: 'it says it is not ready yet' };
  if (temporaryStatus(status)) return { state: 'waiting', on: `it answered ${status}: ${body.slice(0, 200)}` };
  return { state: 'hopeless', reason: `it answered ${status}, which says nothing of whether it is ready: ${body.slice(0, 200)}` };
}
