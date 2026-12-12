import protos from '@temporalio/proto';
import { FRONTEND_SERVICE, TEMPORAL_SYSTEM_NAMESPACE } from '@koala/engine-core/temporal-setup';
import type { NamespacesPage, TemporalAt, TemporalConnect, TemporalNamespaces } from '../src/temporal/temporal.js';

const GRPC_NAMES = ['OK', 'CANCELLED', 'UNKNOWN', 'INVALID_ARGUMENT', 'DEADLINE_EXCEEDED', 'NOT_FOUND', 'ALREADY_EXISTS', 'PERMISSION_DENIED', 'RESOURCE_EXHAUSTED', 'FAILED_PRECONDITION', 'ABORTED', 'OUT_OF_RANGE', 'UNIMPLEMENTED', 'INTERNAL', 'UNAVAILABLE', 'DATA_LOSS', 'UNAUTHENTICATED'] as const;

export const grpcError = (code: number, details: string): Error =>
  Object.assign(new Error(`${code} ${GRPC_NAMES[code] ?? 'UNKNOWN'}: ${details}`), { code, details, metadata: {} });

const { NAMESPACE_STATE_REGISTERED, NAMESPACE_STATE_DELETED } = protos.temporal.api.enums.v1.NamespaceState;
const SERVING = protos.grpc.health.v1.HealthCheckResponse.ServingStatus.SERVING;
const KNOWN_SERVICES = ['', FRONTEND_SERVICE];
const START_DEV_NAMESPACES = [TEMPORAL_SYSTEM_NAMESPACE, 'default'];

export type TemporalOperation = 'check' | 'registerNamespace' | 'describeNamespace' | 'listNamespaces' | 'listWorkflowExecutions' | 'listSearchAttributes' | 'addSearchAttributes' | 'deleteNamespace';

export interface TemporalAsk {
  operation: TemporalOperation;
  namespace?: string;
  key?: string;
}

interface Namespace {
  id: string;
  name: string;
  state: protos.temporal.api.enums.v1.NamespaceState;
  attributes: Record<string, protos.temporal.api.enums.v1.IndexedValueType>;
}

export interface ScriptedTemporal {
  connect: TemporalConnect;
  asked: TemporalAsk[];
  connections(): { opened: number; closed: number };
  refuseNext(operation: TemporalOperation, error: Error): void;
}

const ATTRIBUTE_IN_QUERY = /([A-Za-z_]\w*)\s*=/g;

const pageToken = (offset: number): Uint8Array => new TextEncoder().encode(String(offset));
const offsetOf = (token: Uint8Array | null | undefined): number => (token && token.length > 0 ? Number(new TextDecoder().decode(token)) : 0);

export function scriptedTemporal(options: { namespaces?: readonly string[] } = {}): ScriptedTemporal {
  let made = 0;
  const namespaces: Namespace[] = [];
  const add = (name: string): Namespace => {
    made += 1;
    const namespace: Namespace = { id: `namespace-${made}`, name, state: NAMESPACE_STATE_REGISTERED, attributes: {} };
    namespaces.push(namespace);
    return namespace;
  };
  for (const name of options.namespaces ?? START_DEV_NAMESPACES) add(name);
  const asked: TemporalAsk[] = [];
  const refusals = new Map<TemporalOperation, Error>();
  const counts = { opened: 0, closed: 0 };

  const registered = (name: string | null | undefined): Namespace => {
    const found = namespaces.find((one) => one.name === name && one.state === NAMESPACE_STATE_REGISTERED);
    if (!found) throw grpcError(5, `Namespace ${name ?? ''} is not found.`);
    return found;
  };

  function connection(): TemporalNamespaces {
    let key: string | undefined;
    const answer = async <T>(operation: TemporalOperation, namespace: string | null | undefined, act: () => T): Promise<T> => {
      asked.push({ operation, ...(namespace ? { namespace } : {}), ...(key === undefined ? {} : { key }) });
      const refused = refusals.get(operation);
      if (refused) {
        refusals.delete(operation);
        throw refused;
      }
      return act();
    };
    return {
      healthService: {
        check: (request) => answer('check', undefined, () => {
          if (!KNOWN_SERVICES.includes(request.service ?? '')) throw grpcError(5, `Unknown service ${request.service ?? ''}`);
          return { status: SERVING };
        }),
      },
      workflowService: {
        registerNamespace: (request) => answer('registerNamespace', request.namespace, () => {
          if (!request.workflowExecutionRetentionPeriod?.seconds) throw grpcError(3, 'A valid retention period is not set on request.');
          if (namespaces.some((one) => one.name === request.namespace && one.state === NAMESPACE_STATE_REGISTERED)) throw grpcError(6, 'Namespace already exists.');
          add(request.namespace ?? '');
          return {};
        }),
        describeNamespace: (request) => answer('describeNamespace', request.namespace, () => {
          const found = registered(request.namespace);
          return { namespaceInfo: { id: found.id, name: found.name, state: found.state } };
        }),
        listNamespaces: (request) => answer('listNamespaces', undefined, (): NamespacesPage => {
          const from = offsetOf(request.nextPageToken);
          const size = request.pageSize && request.pageSize > 0 ? request.pageSize : 100;
          const page = namespaces.slice(from, from + size);
          return { namespaces: page.map((one) => ({ namespaceInfo: { id: one.id, name: one.name, state: one.state } })), nextPageToken: from + size < namespaces.length ? pageToken(from + size) : new Uint8Array() };
        }),
        listWorkflowExecutions: (request) => answer('listWorkflowExecutions', request.namespace, () => {
          const found = registered(request.namespace);
          for (const [, name] of request.query.matchAll(ATTRIBUTE_IN_QUERY)) {
            if (name !== undefined && !(name in found.attributes)) throw grpcError(3, `Namespace ${found.name} has no mapping defined for search attribute ${name}`);
          }
          return { executions: [], nextPageToken: new Uint8Array() };
        }),
      },
      operatorService: {
        listSearchAttributes: (request) => answer('listSearchAttributes', request.namespace, () => ({ customAttributes: { ...registered(request.namespace).attributes } })),
        addSearchAttributes: (request) => answer('addSearchAttributes', request.namespace, () => {
          const found = registered(request.namespace);
          Object.assign(found.attributes, request.searchAttributes ?? {});
          return {};
        }),
        deleteNamespace: (request) => answer('deleteNamespace', request.namespace, () => {
          const found = registered(request.namespace);
          found.state = NAMESPACE_STATE_DELETED;
          found.name = `${found.name}-deleted-${found.id}`;
          return { deletedNamespace: found.name };
        }),
      },
      async withApiKey<R>(apiKey: string, fn: () => Promise<R>): Promise<R> {
        const before = key;
        key = apiKey;
        try {
          return await fn();
        } finally {
          key = before;
        }
      },
      async close() {
        counts.closed += 1;
      },
    };
  }

  return {
    connect: async (_temporal: TemporalAt) => {
      counts.opened += 1;
      return connection();
    },
    asked,
    connections: () => ({ ...counts }),
    refuseNext: (operation, error) => { refusals.set(operation, error); },
  };
}
