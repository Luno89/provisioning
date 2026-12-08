import { TimeSkippingWorkflowClient } from '@temporalio/testing';
import { bundleWorkflowCode, type WorkflowBundle } from '@temporalio/worker';
import { randomBytes, randomUUID } from 'node:crypto';
import { dirname } from 'node:path';
import type { Client } from '@temporalio/client';
import { runSteps } from '@koala/provision';
import { memoryReporter } from '@koala/provision/testing';
import { TEMPORAL_PROCESS_NAMESPACE, temporalSetUpStep, temporalWipe, type TemporalAt } from '@koala/environments/temporal';
import { testDatabaseStamp } from '../../platform/lib/test-database.js';
import { afterAll, beforeAll, beforeEach, inject } from 'vitest';
import type { TemporalPayloads } from '@koala/engine-core/temporal';
import { temporalAt, testClient, testPayloads, timeSkippingClient, timeSkippingTemporal, type TestTemporal } from '@koala/engine-core/testing/temporal';
import { registerOwnerAttribute } from '@koala/engine-core/temporal-setup';

export type { TestTemporal } from '@koala/engine-core/testing/temporal';

export interface FreshNamespace {
  namespace: string;
  drop(): Promise<void>;
}

const LAYER_KEY = randomBytes(32).toString('hex');

export const layerTemporal = (namespace: string): TemporalAt => ({ address: inject('temporalTlsAddress'), namespace, tlsDir: dirname(inject('temporalCa')), key: () => LAYER_KEY });

const quiet = { line: () => undefined };

export const wipeLayerTemporal = (mark: string): Promise<void> => temporalWipe(layerTemporal(TEMPORAL_PROCESS_NAMESPACE))({}, quiet, { mark });

export async function freshNamespace(): Promise<FreshNamespace> {
  const at = layerTemporal(`${testDatabaseStamp()}-${randomUUID().slice(0, 8)}`);
  await runSteps([temporalSetUpStep(at)], {}, memoryReporter());
  return { namespace: at.namespace, drop: () => wipeLayerTemporal(at.namespace) };
}

export async function realTemporalEnvironment(payloads: TemporalPayloads = testPayloads()): Promise<TestTemporal> {
  const address = inject('temporalAddress');
  if (!address) throw new Error('this layer has no Temporal of the run\'s: a real Temporal environment is taken only in a layer whose global setup starts the run\'s Temporal (packages/environments/testing/temporal-setup.ts)');
  const fresh = await freshNamespace();
  const env = await temporalAt(address, { namespace: fresh.namespace, payloads });
  const teardown = env.teardown.bind(env);
  env.teardown = async () => {
    await teardown();
    await fresh.drop();
  };
  return env;
}

export async function clockSkippingEnvironment(payloads: TemporalPayloads = testPayloads()): Promise<TestTemporal> {
  const env = await timeSkippingTemporal(payloads);
  await registerOwnerAttribute(env.connection, env.namespace ?? 'default');
  return env;
}

export interface TestWorld {
  namespace: string;
  client: Client;
}

export async function newWorld(env: TestTemporal): Promise<TestWorld> {
  if (!env.supportsTimeSkipping) throw new Error('a world of its own is a namespace the time-skipping server makes on first use; on a real server, take a freshNamespace');
  const namespace = `world-${randomUUID()}`;
  await registerOwnerAttribute(env.connection, namespace);
  const client = testClient(env, { namespace });
  if (env.client.workflow instanceof TimeSkippingWorkflowClient) Object.defineProperty(client, 'workflow', { value: timeSkippingClient(env, { namespace }) });
  return { namespace, client };
}

export interface WorldPerTest {
  readonly env: TestTemporal;
  readonly world: TestWorld;
}

export function worldPerTest(): WorldPerTest {
  let env: TestTemporal | undefined;
  let world: TestWorld | undefined;
  beforeAll(async () => { env = await clockSkippingEnvironment(); });
  beforeEach(async () => { world = await newWorld(made(env)); });
  afterAll(async () => { await env?.teardown(); });
  return {
    get env() { return made(env); },
    get world() { return made(world); },
  };
}

const made = <T>(thing: T | undefined): T => {
  if (thing === undefined) throw new Error('this file\'s Temporal environment and world are made in beforeAll and beforeEach; a test reached them before they were made');
  return thing;
};

export async function temporalTestEnvironment(payloads: TemporalPayloads = testPayloads()): Promise<TestTemporal> {
  const env = await clockSkippingEnvironment(payloads);
  Object.defineProperty(env, 'client', { value: testClient(env) });
  return env;
}

const bundles = new Map<string, Promise<WorkflowBundle>>();

export function bundled(workflowsPath: string, workflowInterceptorModules: string[] = []): Promise<WorkflowBundle> {
  const key = [workflowsPath, ...workflowInterceptorModules].join('\n');
  let bundle = bundles.get(key);
  if (!bundle) {
    bundle = bundleWorkflowCode({ workflowsPath, workflowInterceptorModules });
    bundles.set(key, bundle);
  }
  return bundle;
}
