import { failureOf } from '@koala/engine-core/failures';
import { reopening, type Reopening } from '@koala/engine-core/reopening';
import { OWNER_ATTRIBUTE, PROJECT_ATTRIBUTE } from './workflow-owner.js';

export const TEMPORAL_SYSTEM_NAMESPACE = 'temporal-system';

export const KOALA_SEARCH_ATTRIBUTES = [OWNER_ATTRIBUTE, PROJECT_ATTRIBUTE] as const;

export interface TemporalSetUpAsks {
  workflowService: {
    describeNamespace(request: { namespace: string }): Promise<unknown>;
    listWorkflowExecutions(request: { namespace: string; query: string; pageSize: number }): Promise<unknown>;
  };
  operatorService: { listSearchAttributes(request: { namespace: string }): Promise<{ customAttributes?: Record<string, unknown> | null }> };
}

export type TemporalSetUp = { done: true } | { done: false; missing: string };

const GRPC_NOT_FOUND = 5;

const notFound = (err: unknown): boolean => (err as { code?: unknown } | undefined)?.code === GRPC_NOT_FOUND;

const GRPC_INVALID_ARGUMENT = 3;

const NOT_YET_MAPPED = ['has no mapping defined for search attribute', 'invalid search attribute'] as const;

const notYetMapped = (err: unknown): boolean => {
  const failed = err as { code?: unknown; details?: unknown } | undefined;
  const details = failed?.details;
  return failed?.code === GRPC_INVALID_ARGUMENT && typeof details === 'string' && NOT_YET_MAPPED.some((said) => details.includes(said));
};

export async function temporalSetUpState(asks: TemporalSetUpAsks, namespace: string): Promise<TemporalSetUp> {
  try {
    await asks.workflowService.describeNamespace({ namespace });
  } catch (err) {
    if (notFound(err)) return { done: false, missing: 'the namespace is not there yet' };
    throw err;
  }
  const notEverywhere: TemporalSetUp = { done: false, missing: 'Temporal describes the namespace but does not know it everywhere yet' };
  let customAttributes: Record<string, unknown> | null | undefined;
  try {
    ({ customAttributes } = await asks.operatorService.listSearchAttributes({ namespace }));
  } catch (err) {
    if (notFound(err)) return notEverywhere;
    throw err;
  }
  const unlisted = KOALA_SEARCH_ATTRIBUTES.map((attribute) => attribute.name).filter((name) => !(name in (customAttributes ?? {})));
  if (unlisted.length > 0) return { done: false, missing: `${unlisted.join(' and ')} ${unlisted.length === 1 ? 'is' : 'are'} not registered yet` };
  const names = KOALA_SEARCH_ATTRIBUTES.map((attribute) => attribute.name);
  try {
    await asks.workflowService.listWorkflowExecutions({ namespace, query: names.map((name) => `${name} = 'temporal-setup'`).join(' AND '), pageSize: 1 });
  } catch (err) {
    if (notFound(err)) return notEverywhere;
    if (notYetMapped(err)) return { done: false, missing: `Temporal lists ${names.join(' and ')} but cannot use them in a query yet` };
    throw err;
  }
  return { done: true };
}

export async function onceNamespaceKnown(add: () => Promise<void>, namespace: string, say: (line: string) => void, again: Reopening = reopening()): Promise<void> {
  for (;;) {
    try {
      return await add();
    } catch (err) {
      if (!notFound(err)) throw err;
    }
    say(`waiting for Temporal's frontend to know the namespace ${namespace} it registered, to add the search attributes Koala uses`);
    await again.after();
  }
}

async function askedUntil<T>(ask: () => Promise<{ got: T } | { notYet: string }>, waitingFor: string, refused: string, say: (line: string) => void, again: Reopening): Promise<T> {
  for (;;) {
    let why: string;
    try {
      const answer = await ask();
      if ('got' in answer) return answer.got;
      why = answer.notYet;
    } catch (err) {
      const failure = failureOf(err);
      if (failure.kind === 'final') throw new Error(`${refused}: ${failure.reason}`, { cause: err });
      why = failure.reason;
    }
    say(`${waitingFor}: ${why}`);
    await again.after();
  }
}

export const untilConnected = <T>(connect: () => Promise<T>, say: (line: string) => void, again: Reopening = reopening()): Promise<T> =>
  askedUntil(async () => ({ got: await connect() }), 'waiting for Temporal to answer', 'Temporal cannot be reached', say, again);

export const FRONTEND_SERVICE = 'temporal.api.workflowservice.v1.WorkflowService';
const SERVING = 1;

export interface TemporalHealth { check(request: { service: string }): Promise<{ status?: number | null }> }

export const untilServing = (health: TemporalHealth, say: (line: string) => void, again: Reopening = reopening()): Promise<void> =>
  askedUntil(async () => ((await health.check({ service: FRONTEND_SERVICE })).status === SERVING ? { got: undefined } : { notYet: 'it says it does not serve yet' }),
    'waiting for Temporal\'s frontend to serve', 'Temporal\'s frontend cannot be asked whether it serves', say, again);

export const untilRegistered = (register: () => Promise<void>, namespace: string, say: (line: string) => void, again: Reopening = reopening()): Promise<void> =>
  askedUntil(async () => ({ got: await register() }), `waiting to register Temporal's namespace ${namespace}`, `Temporal's namespace ${namespace} cannot be registered`, say, again);

export async function untilTemporalSetUp(asks: TemporalSetUpAsks, namespace: string, say: (line: string) => void, again: Reopening = reopening()): Promise<void> {
  for (;;) {
    let missing: string;
    try {
      const state = await temporalSetUpState(asks, namespace);
      if (state.done) return;
      missing = state.missing;
    } catch (err) {
      const failure = failureOf(err);
      if (failure.kind === 'final') throw new Error(`Temporal's namespace ${namespace} cannot be set up: ${failure.reason}`, { cause: err });
      missing = failure.reason;
    }
    say(`waiting for Temporal's namespace ${namespace} to be set up: ${missing}`);
    await again.after();
  }
}
