import { randomUUID } from 'node:crypto';
import { isGrpcServiceError } from '@temporalio/client';
import protos from '@temporalio/proto';
import { describe, expect, it } from 'vitest';
import { alreadyThere, FRONTEND_SERVICE, KOALA_SEARCH_ATTRIBUTES, notFound, notYetMapped, TEMPORAL_SETUP_QUERY, TEMPORAL_SYSTEM_NAMESPACE } from '@koala/engine-core/temporal-setup';
import { registeredOn, type TemporalNamespaces } from '../src/temporal/temporal.js';

const KEYWORD = protos.temporal.api.enums.v1.IndexedValueType.INDEXED_VALUE_TYPE_KEYWORD;
const SERVING = protos.grpc.health.v1.HealthCheckResponse.ServingStatus.SERVING;
const KOALA_ATTRIBUTES = KOALA_SEARCH_ATTRIBUTES.map((attribute) => attribute.name);

const fresh = (): string => `contract-${randomUUID()}`;

const DAY = protos.google.protobuf.Duration.fromObject({ seconds: 86_400 });

const register = (connection: TemporalNamespaces, namespace: string): Promise<unknown> => connection.workflowService.registerNamespace({ namespace, workflowExecutionRetentionPeriod: DAY });

async function refusal(asking: Promise<unknown>): Promise<unknown> {
  return asking.then(() => new Error('it answered where it was to refuse'), (refused: unknown) => refused);
}

async function refusedAs(asking: Promise<unknown>, code: number, name: string, says: (refused: unknown) => boolean): Promise<void> {
  const refused = await refusal(asking);
  expect(isGrpcServiceError(refused)).toBe(true);
  expect(refused).toMatchObject({ code });
  expect((refused as Error).message).toMatch(new RegExp(`^${code} ${name}: `));
  expect(says(refused)).toBe(true);
}

async function pages(connection: TemporalNamespaces, pageSize: number): Promise<{ names: string[]; sizes: number[] }> {
  const names: string[] = [];
  const sizes: number[] = [];
  let next: Uint8Array | undefined;
  do {
    const page = await connection.workflowService.listNamespaces({ pageSize, ...(next ? { nextPageToken: next } : {}) });
    sizes.push(page.namespaces.length);
    const read = registeredOn(page);
    names.push(...read.names);
    next = read.next;
  } while (next);
  return { names, sizes };
}

const addKoalaAttributes = async (connection: TemporalNamespaces, namespace: string): Promise<void> => {
  for (const name of KOALA_ATTRIBUTES) await connection.operatorService.addSearchAttributes({ namespace, searchAttributes: { [name]: KEYWORD } });
};

export function temporalContract(name: string, connect: () => Promise<TemporalNamespaces>): void {
  const on = async (ask: (connection: TemporalNamespaces) => Promise<void>): Promise<void> => {
    const connection = await connect();
    try {
      await ask(connection);
    } finally {
      await connection.close();
    }
  };

  describe(`${name} as Koala's setup asks it`, () => {
    it('says its frontend serves', () => on(async (connection) => {
      expect(await connection.healthService.check({ service: FRONTEND_SERVICE })).toMatchObject({ status: SERVING });
    }));

    it('lists its own system namespace as registered', () => on(async (connection) => {
      expect((await pages(connection, 100)).names).toContain(TEMPORAL_SYSTEM_NAMESPACE);
    }));

    it('does not know a namespace never registered, whether it is described, its attributes listed or added to, queried or deleted', () => on(async (connection) => {
      const namespace = fresh();
      await refusedAs(connection.workflowService.describeNamespace({ namespace }), 5, 'NOT_FOUND', notFound);
      await refusedAs(connection.operatorService.listSearchAttributes({ namespace }), 5, 'NOT_FOUND', notFound);
      await refusedAs(connection.operatorService.addSearchAttributes({ namespace, searchAttributes: { KoalaOwner: KEYWORD } }), 5, 'NOT_FOUND', notFound);
      await refusedAs(connection.workflowService.listWorkflowExecutions({ namespace, query: TEMPORAL_SETUP_QUERY, pageSize: 1 }), 5, 'NOT_FOUND', notFound);
      await refusedAs(connection.operatorService.deleteNamespace({ namespace }), 5, 'NOT_FOUND', notFound);
    }));

    it('refuses a namespace registered with no retention period', () => on(async (connection) => {
      await refusedAs(connection.workflowService.registerNamespace({ namespace: fresh() }), 3, 'INVALID_ARGUMENT', (refused) => !notFound(refused));
    }));

    it('registers a namespace once, then describes it and lists it as registered, and answers a second registering that it already exists', () => on(async (connection) => {
      const namespace = fresh();
      await register(connection, namespace);
      expect(await connection.workflowService.describeNamespace({ namespace })).toMatchObject({ namespaceInfo: { name: namespace, state: protos.temporal.api.enums.v1.NamespaceState.NAMESPACE_STATE_REGISTERED } });
      expect((await pages(connection, 100)).names).toContain(namespace);
      await refusedAs(register(connection, namespace), 6, 'ALREADY_EXISTS', alreadyThere);
    }));

    it('has none of Koala\'s attributes on a namespace just registered, and refuses a query by them as not mapped yet', () => on(async (connection) => {
      const namespace = fresh();
      await register(connection, namespace);
      const { customAttributes } = await connection.operatorService.listSearchAttributes({ namespace });
      expect(KOALA_ATTRIBUTES.filter((attribute) => attribute in (customAttributes ?? {}))).toEqual([]);
      await refusedAs(connection.workflowService.listWorkflowExecutions({ namespace, query: TEMPORAL_SETUP_QUERY, pageSize: 1 }), 3, 'INVALID_ARGUMENT', notYetMapped);
    }));

    it('adds Koala\'s attributes as keywords, then lists them, takes them added again, and answers a query by them', () => on(async (connection) => {
      const namespace = fresh();
      await register(connection, namespace);
      await addKoalaAttributes(connection, namespace);
      await addKoalaAttributes(connection, namespace);
      const { customAttributes } = await connection.operatorService.listSearchAttributes({ namespace });
      expect(customAttributes).toMatchObject(Object.fromEntries(KOALA_ATTRIBUTES.map((attribute) => [attribute, KEYWORD])));
      expect(await connection.workflowService.listWorkflowExecutions({ namespace, query: TEMPORAL_SETUP_QUERY, pageSize: 1 })).toMatchObject({ executions: [] });
    }));

    it('lists every registered namespace across pages no larger than asked', () => on(async (connection) => {
      const made = [fresh(), fresh(), fresh()];
      for (const namespace of made) await register(connection, namespace);
      const listed = await pages(connection, 2);
      expect(listed.names).toEqual(expect.arrayContaining(made));
      expect(Math.max(...listed.sizes)).toBeLessThanOrEqual(2);
      expect(listed.sizes.length).toBeGreaterThan(1);
    }));

    it('deletes a namespace, which is then neither described nor listed as registered, and whose name can be registered again', () => on(async (connection) => {
      const namespace = fresh();
      await register(connection, namespace);
      await connection.operatorService.deleteNamespace({ namespace });
      await refusedAs(connection.workflowService.describeNamespace({ namespace }), 5, 'NOT_FOUND', notFound);
      expect((await pages(connection, 100)).names).not.toContain(namespace);
      await register(connection, namespace);
      expect(await connection.workflowService.describeNamespace({ namespace })).toMatchObject({ namespaceInfo: { name: namespace } });
    }));

    it('asks under the key it is given and hands back the answer', () => on(async (connection) => {
      const described = await connection.withApiKey('a key', () => connection.workflowService.describeNamespace({ namespace: TEMPORAL_SYSTEM_NAMESPACE }));
      expect(described).toMatchObject({ namespaceInfo: { name: TEMPORAL_SYSTEM_NAMESPACE } });
    }));
  });
}
