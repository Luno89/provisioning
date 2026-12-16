import { randomUUID } from 'node:crypto';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, describe, expect, inject, it } from 'vitest';
import type { ProvisionTarget } from '@koala/engine-core/koala-install';
import { outageInFrontOf, type Outage } from '@koala/engine-core/testing/outage';
import type { Client, Connection } from '@temporalio/client';
import { connectTemporal, createClient } from '@koala/engine-core/temporal';
import { temporalDial } from '@koala/engine-core/temporal-dial';
import type { TestTemporal } from '@koala/engine-core/testing/temporal';
import { reopening } from '@koala/engine-core/reopening';
import { closedWith, endingOf } from '../platform/lib/workflow-close.js';
import { thrownFor } from '../platform/lib/dependencies.js';
import { DependencyStates } from '../platform/services/DependencyStates.js';
import { provisionPieceStart } from './provision-piece.js';
import type { ProvisionPieceInput } from '../infrastructure/index.js';
import { bundled, layerTemporal, realTemporalEnvironment } from './testing/temporal-test-env.js';
import { testWorker } from './testing/test-worker.js';

const __dirname = dirname(fileURLToPath(import.meta.url));
const WORLD = `outages-${randomUUID().slice(0, 8)}`;

let env: TestTemporal;
let relay: Outage;
let relayed: Connection;
let throughRelay: Client;

beforeAll(async () => {
  env = await realTemporalEnvironment();
  const namespace = env.namespace ?? 'default';
  relay = await outageInFrontOf(inject('temporalTlsAddress'));
  relayed = await connectTemporal(temporalDial('koala-backend', { temporal: { address: relay.address, namespace, caPath: inject('temporalCa') }, keys: { temporal: layerTemporal(namespace).key() } }), 'client');
  throughRelay = createClient({ connection: relayed, namespace, payloads: env.payloads });
});
afterAll(async () => {
  await relayed?.close();
  await relay?.close();
  await env?.teardown();
});

const KOALA: ProvisionTarget = { kind: 'koala', clusterId: `${WORLD}-desk` };

function opened(): { promise: Promise<void>; open: () => void } {
  let open!: () => void;
  const promise = new Promise<void>((done) => { open = done; });
  return { promise, open };
}

async function withRunningPiece<T>(run: (running: { handle: Awaited<ReturnType<Client['workflow']['start']>>; finish: () => void }) => Promise<T>): Promise<T> {
  const taskQueue = `${WORLD}-${randomUUID().slice(0, 8)}`;
  const started = opened();
  const finish = opened();
  const worker = await testWorker(env, {
    ...(env.namespace ? { namespace: env.namespace } : {}),
    taskQueue,
    workflowBundle: await bundled(resolve(__dirname, 'ProvisionPieceWorkflow.ts')),
    activities: { ProvisionPieceActivity: async () => { started.open(); await finish.promise; } },
  });
  const piece: ProvisionPieceInput = { ownerId: 'bo', recordId: `provision-${KOALA.clusterId}~${randomUUID().slice(0, 8)}`, target: KOALA, revision: 3, piece: 'egress' };
  return worker.runUntil(async () => {
    const handle = await throughRelay.workflow.start('ProvisionPieceWorkflow', provisionPieceStart(piece, taskQueue));
    await started.promise;
    return run({ handle, finish: finish.open });
  });
}

describe('Koala waiting on its own work while Temporal goes away and comes back, as an upgrade restarts it', () => {
  it('reads how a setup piece ended once Temporal answers again, when Temporal went away while the setup waited on it', async () => {
    const waited: string[] = [];
    const back = reopening(0);
    let askedWhileAway: number | undefined;
    const again = { ...back, get seconds() { return 0; }, after: async () => { askedWhileAway = relay.refused; waited.push('Temporal away'); relay.up(); } };
    const ended = await withRunningPiece(async ({ handle, finish }) => {
      relay.down();
      const ending = endingOf(handle, again);
      finish();
      await env.client.workflow.getHandle(handle.workflowId).result();
      return ending;
    });
    expect(ended).toEqual({ ended: { ok: true } });
    expect(waited.length).toBeGreaterThan(0);
    expect(askedWhileAway).toBe(0);
  });

  it('re-opens a workflow follow at once without marking Temporal down when the server closes the open connection while staying up', async () => {
    const states = new DependencyStates({ process: 'backend', described: ['temporal'], log: () => undefined });
    try {
      const closed = await withRunningPiece(async ({ handle, finish }) => {
        const polling = relay.activity();
        const closing = closedWith(handle).catch((err: unknown) => { throw thrownFor(states, 'temporal', err); });
        await polling;
        const reopened = relay.opened();
        relay.drop();
        await reopened;
        finish();
        return closing;
      });
      expect(closed).toEqual({ as: 'COMPLETED' });
      expect(states.stateOf('temporal')).toEqual({ state: 'answering' });
    } finally {
      states.stop();
    }
  });

  it('still marks Temporal down with its reason when Temporal goes away while a workflow is being followed', async () => {
    const states = new DependencyStates({ process: 'backend', described: ['temporal'], log: () => undefined });
    try {
      await withRunningPiece(async ({ handle, finish }) => {
        const polling = relay.activity();
        const closing = closedWith(handle).catch((err: unknown) => { throw thrownFor(states, 'temporal', err); });
        await polling;
        relay.down();
        await expect(closing).rejects.toThrow(/Temporal isn't answering/);
        expect(states.stateOf('temporal').state).toBe('down');
        relay.up();
        finish();
        await env.client.workflow.getHandle(handle.workflowId).result();
      });
    } finally {
      relay.up();
      states.stop();
    }
  });
});
