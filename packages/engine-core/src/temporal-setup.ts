import { isGrpcServiceError, type Connection } from '@temporalio/client';
import protos from '@temporalio/proto';
import Long from 'long';
import { failureOf, stillDown } from './failures.js';
import { temporalToken } from './temporal-auth.js';
import { reopening, type Reopening } from './reopening.js';
import { OWNER_ATTRIBUTE, PROJECT_ATTRIBUTE } from './workflow-owner.js';

export const TEMPORAL_SYSTEM_NAMESPACE = 'temporal-system';

export const KOALA_SEARCH_ATTRIBUTES = [OWNER_ATTRIBUTE, PROJECT_ATTRIBUTE] as const;

const SEARCH_ATTRIBUTE_NAMES = KOALA_SEARCH_ATTRIBUTES.map((attribute) => attribute.name);

export const TEMPORAL_SETUP_QUERY = SEARCH_ATTRIBUTE_NAMES.map((name) => `${name} = 'temporal-setup'`).join(' AND ');

export interface DescribedNamespace {
  namespaceInfo?: { state?: protos.temporal.api.enums.v1.NamespaceState | null } | null;
}

export interface TemporalSetUpAsks {
  workflowService: {
    describeNamespace(request: { namespace: string }): Promise<DescribedNamespace>;
    listWorkflowExecutions(request: { namespace: string; query: string; pageSize: number }): Promise<unknown>;
  };
  operatorService: { listSearchAttributes(request: { namespace: string }): Promise<{ customAttributes?: Record<string, unknown> | null }> };
}

export type TemporalSetUp = { done: true } | { done: false; missing: string };

const GRPC_NOT_FOUND = 5;

export const notFound = (err: unknown): boolean => (err as { code?: unknown } | undefined)?.code === GRPC_NOT_FOUND;

const GRPC_INVALID_ARGUMENT = 3;

const NOT_YET_MAPPED = ['has no mapping defined for search attribute', 'invalid search attribute'] as const;

export const notYetMapped = (err: unknown): boolean => {
  const failed = err as { code?: unknown; details?: unknown } | undefined;
  const details = failed?.details;
  return failed?.code === GRPC_INVALID_ARGUMENT && typeof details === 'string' && NOT_YET_MAPPED.some((said) => details.includes(said));
};

const GRPC_FAILED_PRECONDITION = 9;

export const frontendStillDeleted = (err: unknown): boolean => {
  const failed = err as { code?: unknown; details?: unknown } | undefined;
  return failed?.code === GRPC_FAILED_PRECONDITION && typeof failed.details === 'string' && failed.details.includes('invalid state: Deleted');
};

const { NAMESPACE_STATE_REGISTERED, NAMESPACE_STATE_DELETED } = protos.temporal.api.enums.v1.NamespaceState;

const DELETED_NOT_LET_GO = 'is deleted, and Temporal has not let go of it yet';

function notRegistered(described: DescribedNamespace, namespace: string): string | undefined {
  const state = described.namespaceInfo?.state;
  if (state === NAMESPACE_STATE_REGISTERED) return undefined;
  if (state === NAMESPACE_STATE_DELETED) return DELETED_NOT_LET_GO;
  throw new Error(`Temporal holds the namespace ${namespace} as ${state === undefined || state === null ? 'in no state' : protos.temporal.api.enums.v1.NamespaceState[state]}, and Koala uses only a registered one`);
}

export async function temporalSetUpState(asks: TemporalSetUpAsks, namespace: string): Promise<TemporalSetUp> {
  let described: DescribedNamespace;
  try {
    described = await asks.workflowService.describeNamespace({ namespace });
  } catch (err) {
    if (notFound(err)) return { done: false, missing: 'the namespace is not there yet' };
    throw err;
  }
  const deleted = notRegistered(described, namespace);
  if (deleted) return { done: false, missing: `the namespace ${deleted}` };
  const notEverywhere: TemporalSetUp = { done: false, missing: 'Temporal describes the namespace but does not know it everywhere yet' };
  const stillDeleted: TemporalSetUp = { done: false, missing: `Temporal's frontend still knows the namespace ${namespace} it deleted` };
  let customAttributes: Record<string, unknown> | null | undefined;
  try {
    ({ customAttributes } = await asks.operatorService.listSearchAttributes({ namespace }));
  } catch (err) {
    if (notFound(err)) return notEverywhere;
    if (frontendStillDeleted(err)) return stillDeleted;
    throw err;
  }
  const unlisted = KOALA_SEARCH_ATTRIBUTES.map((attribute) => attribute.name).filter((name) => !(name in (customAttributes ?? {})));
  if (unlisted.length > 0) return { done: false, missing: `${unlisted.join(' and ')} ${unlisted.length === 1 ? 'is' : 'are'} not registered yet` };
  try {
    await asks.workflowService.listWorkflowExecutions({ namespace, query: TEMPORAL_SETUP_QUERY, pageSize: 1 });
  } catch (err) {
    if (notFound(err)) return notEverywhere;
    if (frontendStillDeleted(err)) return stillDeleted;
    if (notYetMapped(err)) return { done: false, missing: `Temporal lists ${SEARCH_ATTRIBUTE_NAMES.join(' and ')} but cannot use them in a query yet` };
    throw err;
  }
  return { done: true };
}

export async function onceNamespaceKnown(add: () => Promise<void>, namespace: string, say: (line: string) => void, again: Reopening = reopening()): Promise<void> {
  for (;;) {
    try {
      return await add();
    } catch (err) {
      if (notFound(err)) say(`waiting for Temporal's frontend to know the namespace ${namespace} it registered, to add the search attributes Koala uses`);
      else if (frontendStillDeleted(err)) say(`waiting for Temporal's frontend to let go of the namespace ${namespace} it deleted, to add the search attributes Koala uses`);
      else {
        const failure = failureOf(err);
        if (failure.kind === 'final') throw err;
        say(`waiting to add the search attributes Koala uses to Temporal's namespace ${namespace}: ${failure.reason}`);
      }
    }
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

const GRPC_ALREADY_EXISTS = 6;

export const alreadyThere = (err: unknown): boolean => isGrpcServiceError(err) && err.code === GRPC_ALREADY_EXISTS;

async function madeOrThere(make: () => Promise<unknown>): Promise<void> {
  try {
    await make();
  } catch (err) {
    if (!alreadyThere(err)) throw err;
  }
}

async function registeredUnlessDeleted(register: () => Promise<unknown>, describe: () => Promise<DescribedNamespace>, namespace: string): Promise<void> {
  try {
    await register();
    return;
  } catch (err) {
    if (!alreadyThere(err)) throw err;
  }
  const held = notRegistered(await describe(), namespace);
  if (held) throw stillDown(`the namespace ${namespace} Temporal holds ${held}`);
}

export interface TemporalSetUpConnection extends TemporalSetUpAsks {
  healthService: TemporalHealth;
  workflowService: TemporalSetUpAsks['workflowService'] & { registerNamespace(request: protos.temporal.api.workflowservice.v1.IRegisterNamespaceRequest): Promise<unknown> };
  operatorService: TemporalSetUpAsks['operatorService'] & { addSearchAttributes(request: protos.temporal.api.operatorservice.v1.IAddSearchAttributesRequest): Promise<unknown> };
  withApiKey: Connection['withApiKey'];
}

export async function registerOwnerAttribute(connection: Pick<TemporalSetUpConnection, 'operatorService' | 'withApiKey'>, namespace: string, adminKey?: string): Promise<void> {
  for (const attribute of KOALA_SEARCH_ATTRIBUTES) {
    const add = () => connection.operatorService.addSearchAttributes({
      namespace,
      searchAttributes: { [attribute.name]: protos.temporal.api.enums.v1.IndexedValueType.INDEXED_VALUE_TYPE_KEYWORD },
    });
    await madeOrThere(() => (adminKey ? connection.withApiKey(adminKey, add) : add()));
  }
}

const NAMESPACE_RETENTION_SECONDS = 86_400;

export interface NamespaceKeys {
  system: string;
  namespace: string;
}

export async function readyNamespace(connection: TemporalSetUpConnection, namespace: string, say: (line: string) => void, keys?: NamespaceKeys): Promise<void> {
  const register = () => connection.workflowService.registerNamespace({
    namespace,
    workflowExecutionRetentionPeriod: { seconds: Long.fromNumber(NAMESPACE_RETENTION_SECONDS) },
  });
  const asSystem = <T>(ask: () => Promise<T>): Promise<T> => (keys ? connection.withApiKey(keys.system, ask) : ask());
  await untilServing(connection.healthService, say);
  await untilRegistered(() => registeredUnlessDeleted(() => asSystem(register), () => asSystem(() => connection.workflowService.describeNamespace({ namespace })), namespace), namespace, say);
  await onceNamespaceKnown(() => registerOwnerAttribute(connection, namespace, keys?.namespace), namespace, say);
}

export async function setUpTemporal(connection: TemporalSetUpConnection, namespace: string, key: string, subject: string, say: (line: string) => void): Promise<void> {
  await readyNamespace(connection, namespace, say, {
    system: temporalToken(key, { subject, namespace: TEMPORAL_SYSTEM_NAMESPACE, role: 'admin' }),
    namespace: temporalToken(key, { subject, namespace, role: 'admin' }),
  });
  await untilTemporalSetUp(connection, namespace, say);
}
