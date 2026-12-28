import { randomUUID } from 'node:crypto';
import { mkdir, mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { ApplicationFailure, Context } from '@temporalio/activity';
import { WorkflowFailedError } from '@temporalio/client';
import { type MachineClusterOp, type MachineClusterResult } from '@koala/engine-core';
import type { ProvisionPieceKey, ProvisionTarget } from '@koala/engine-core/koala-install';
import { pieceAttempt, recordedLines, type ProvisionPieceRun } from '../activities/ProvisionPieceActivity.js';
import { DEFAULT_STREAM_TASK_QUEUE, deviceQueue } from '../engine-host/temporal/contracts.js';
import { openedRecord, provisionPieceWorkflowId, type ProvisionPieceInput } from '../infrastructure/index.js';
import { MemoryInfrastructureStore } from '../infrastructure/testing/memory-store.js';
import { bundled, realTemporalEnvironment } from './testing/temporal-test-env.js';
import { provisionPieceStart } from './provision-piece.js';
import type { ProvisionPieceWorkflow } from './ProvisionPieceWorkflow.js';
import { testWorker } from './testing/test-worker.js';
import type { TestTemporal } from '@koala/engine-core/testing/temporal';
import { recordingProcesses } from '@koala/engine-core/testing/processes';
import { InfrastructureService } from '../infrastructure/index.js';

const __dirname = dirname(fileURLToPath(import.meta.url));
const WORLD = `provision-piece-${randomUUID().slice(0, 8)}`;

let env: TestTemporal;

beforeAll(async () => { env = await realTemporalEnvironment(); });
afterAll(async () => { await env?.teardown(); });

const KOALA: ProvisionTarget = { kind: 'koala', clusterId: `${WORLD}-desk` };

const piece = (key: ProvisionPieceKey, target: ProvisionTarget = KOALA, more: Partial<ProvisionPieceInput> = {}): ProvisionPieceInput => ({
  ownerId: 'bo', recordId: `provision-${target.clusterId}~${randomUUID().slice(0, 8)}`, target, revision: 3, piece: key, ...more,
});

async function running<T>(apply: (run: ProvisionPieceRun) => Promise<void>, drive: (taskQueue: string) => Promise<T>, machine?: { deviceId: string; seen: string[] }): Promise<T> {
  const taskQueue = `${WORLD}-${randomUUID().slice(0, 8)}`;
  const namespace = env.namespace ?? 'default';
  const workers = [await testWorker(env, {
    namespace, taskQueue,
    workflowBundle: await bundled(resolve(__dirname, 'ProvisionPieceWorkflow.ts')),
    activities: { ProvisionPieceActivity: apply },
  })];
  if (machine) {
    workers.push(await testWorker(env, {
      namespace, taskQueue: deviceQueue(machine.deviceId),
      activities: { MachineClusterActivity: async (op: MachineClusterOp): Promise<MachineClusterResult> => { machine.seen.push(`machine ${op.kind}`); return op.kind === 'start' ? { state: 'running', kubeconfig: 'apiVersion: v1 # desk-2', meshIp: '100.64.0.9' } : { state: 'stopped' }; } },
    }));
    workers.push(await testWorker(env, {
      namespace, taskQueue: DEFAULT_STREAM_TASK_QUEUE,
      activities: {
        EngineMachineClusterStartedActivity: async () => { machine.seen.push('recorded started'); },
        EngineMachineClusterIdleActivity: async () => { machine.seen.push('asked idle'); return true; },
        EngineMachineClusterStoppedActivity: async () => { machine.seen.push('recorded stopped'); },
      },
    }));
  }
  const [first, ...rest] = workers;
  return rest.reduce<() => Promise<T>>((inner, worker) => () => worker.runUntil(inner), () => first!.runUntil(drive(taskQueue)))();
}

async function terraformAnswering(first: { code: number; stderr: string }) {
  const root = await mkdtemp(resolve(tmpdir(), 'koala-piece-terraform-'));
  let deploys = 0;
  const processes = recordingProcesses((run) => {
    if (!run.args.includes('deploy')) return { stdout: '' };
    deploys += 1;
    return deploys === 1 ? first : { stdout: 'platform-egress  Apply complete! Resources: 1 added, 0 changed, 0 destroyed.\n' };
  });
  await mkdir(resolve(root, 'mirror'));
  const infra = new InfrastructureService({ cdktfDir: resolve(root, 'app'), stateDir: resolve(root, 'state'), logDir: resolve(root, 'logs'), runsDir: root, mirrorDir: resolve(root, 'mirror'), home: { kind: 'local', dir: resolve(root, 'state') } }, processes);
  return {
    apply: async () => { await infra.deploy('platform-egress', { logFile: resolve(root, 'logs', 'egress.log') }); },
    applying: (run: ProvisionPieceRun, store: MemoryInfrastructureStore) => pieceAttempt(run, { lines: recordedLines(store), attempt: Context.current().info.attempt }, async () => { await infra.deploy('platform-egress', { logFile: resolve(root, 'logs', 'egress.log') }); }),
    deploys: () => deploys,
    gone: () => rm(root, { recursive: true, force: true }),
  };
}

const UNANSWERED_STATE = 'platform-egress  ╷\n│ Error: Failed to load state: Get "https://10.43.0.1:443/api/v1/namespaces/nowrinkles/secrets?labelSelector=app.kubernetes.io%2Fmanaged-by%3Dterraform%2Ctfstate%3Dtrue%2Ctfstate-key%3Dplatform-egress": net/http: TLS handshake timeout\n╵\n';

const startOne = (args: ProvisionPieceInput, taskQueue: string) => env.client.workflow.start<typeof ProvisionPieceWorkflow>('ProvisionPieceWorkflow', provisionPieceStart(args, taskQueue));

async function appliedAfter(firstFailure: string) {
  const terraform = await terraformAnswering({ code: 1, stderr: firstFailure });
  const args = piece('egress');
  const store = new MemoryInfrastructureStore();
  await store.openProvisioning(openedRecord({ ownerId: args.ownerId, target: args.target, revision: args.revision, reason: 'revision', runId: args.recordId, at: '2026-12-03T09:00:00.000Z' }));
  const seen: { state: string; line?: string | undefined }[] = [];
  const watching = store.watchProvisioning((record) => {
    const egress = record.pieces.find((one) => one.key === 'egress');
    if (egress) seen.push({ state: egress.state, line: egress.line });
  });
  const result = await running((run) => terraform.applying(run, store), async (taskQueue) => (await startOne(args, taskQueue)).result()).finally(async () => { await watching.close(); await terraform.gone(); });
  return { result, deploys: terraform.deploys(), seen };
}

describe('one piece of a Koala\'s setup, applied on the cluster queue', () => {
  it('applies the piece on Koala\'s own cluster and ends ok, under the id its run and piece name, owned by the Koala\'s owner', async () => {
    const applied: ProvisionPieceRun[] = [];
    const args = piece('gitea');
    const { result, id, owner } = await running(async (run) => { applied.push(run); }, async (taskQueue) => {
      const handle = await startOne(args, taskQueue);
      return { result: await handle.result(), id: handle.workflowId, owner: (await handle.describe()).typedSearchAttributes.getAll().find((pair) => pair.key.name === 'KoalaOwner')?.value };
    });
    expect(result).toEqual({ ok: true });
    expect(id).toBe(provisionPieceWorkflowId(args.recordId, 'gitea'));
    expect(owner).toBe('bo');
    expect(applied).toEqual([args]);
  });

  it('ends with why once the piece can never come up, rather than failing the run that follows it', async () => {
    const { result, tries } = await (async () => {
      let tries = 0;
      const result = await running(async () => { tries += 1; throw ApplicationFailure.nonRetryable('SearXNG cannot finish: pods "x" is forbidden: exceeded quota: none', 'CannotRollOut'); }, async (taskQueue) => (await startOne(piece('searxng'), taskQueue)).result());
      return { result, tries };
    })();
    expect(result).toEqual({ ok: false, why: 'SearXNG cannot finish: pods "x" is forbidden: exceeded quota: none' });
    expect(tries).toBe(1);
  });

  it('waits out a cluster whose API did not answer Terraform, its record saying so while it waits, and applies the piece again, ending ok', async () => {
    const { result, deploys, seen } = await appliedAfter(UNANSWERED_STATE);
    expect(result).toEqual({ ok: true });
    expect(deploys).toBe(2);
    expect(seen).toEqual([
      { state: 'working', line: 'waiting for this machine\'s cluster to answer: │ Error: Failed to load state: Get "https://10.43.0.1:443/api/v1/namespaces/nowrinkles/secrets?labelSelector=app.kubernetes.io%2Fmanaged-by%3Dterraform%2Ctfstate%3Dtrue%2Ctfstate-key%3Dplatform-egress": net/http: TLS handshake timeout' },
      { state: 'working', line: undefined },
    ]);
  });

  it('waits out a chart\'s host that cannot be reached, its record saying so and never that the piece is set up, and ends ok by itself once it answers', async () => {
    const offline = 'Error: could not download chart: looks like "https://charts.example/helm" is not a valid chart repository or cannot be reached: Get "https://charts.example/helm/index.yaml": dial tcp: lookup charts.example: no such host';
    const { result, deploys, seen } = await appliedAfter(`platform-egress  ╷\n│ ${offline}\n╵\n`);
    expect(result).toEqual({ ok: true });
    expect(deploys).toBe(2);
    expect(seen).toEqual([
      { state: 'working', line: `waiting to try again: a chart of platform-egress could not be downloaded: │ ${offline}` },
      { state: 'working', line: undefined },
    ]);
  });

  it('ends with why the first time Terraform fails for any other reason', async () => {
    const terraform = await terraformAnswering({ code: 1, stderr: 'platform-egress  ╷\n│ Error: Unsupported argument\n│ An argument named "replicas" is not expected here.\n╵\n' });
    const result = await running(terraform.apply, async (taskQueue) => (await startOne(piece('egress'), taskQueue)).result()).finally(terraform.gone);
    expect(result).toMatchObject({ ok: false, why: expect.stringContaining('Error: Unsupported argument') as unknown });
    expect(terraform.deploys()).toBe(1);
  });

  it('is one workflow for one piece of one run however many ask for it at once, applying it once and answering each', async () => {
    let applies = 0;
    let open!: () => void;
    const gate = new Promise<void>((done) => { open = done; });
    const args = piece('monitoring');
    const { results, runs } = await running(async () => { applies += 1; await gate; }, async (taskQueue) => {
      const [one, two] = await Promise.all([startOne(args, taskQueue), startOne(args, taskQueue)]);
      open();
      return { results: await Promise.all([one.result(), two.result()]), runs: new Set([one.firstExecutionRunId, two.firstExecutionRunId]) };
    });
    expect(results).toEqual([{ ok: true }, { ok: true }]);
    expect(runs.size).toBe(1);
    expect(applies).toBe(1);
  });

  it('starts another machine\'s cluster for its collector, hands the piece its kubeconfig, and lets the cluster stop once idle', async () => {
    const deviceId = `${WORLD}-desk-2`;
    const seen: string[] = [];
    const target: ProvisionTarget = { kind: 'machine', clusterId: `${WORLD}-machine-desk-2`, machine: 'desk-2', deviceId };
    const args = piece('monitoring', target);
    const result = await running(async (run) => { seen.push(`applied with ${run.kubeconfig ?? 'nothing'}`); }, async (taskQueue) => (await startOne(args, taskQueue)).result(), { deviceId, seen });
    expect(result).toEqual({ ok: true });
    expect(seen).toEqual(['machine start', 'recorded started', 'applied with apiVersion: v1 # desk-2', 'asked idle', 'machine stop', 'recorded stopped']);
  });

  it('is stopped by cancelling, handing the cancellation on rather than ending with a why', async () => {
    let started!: () => void;
    const applying = new Promise<void>((done) => { started = done; });
    const failed = await running(async () => { started(); await Context.current().cancelled; }, async (taskQueue) => {
      const handle = await startOne(piece('infisical'), taskQueue);
      await applying;
      await handle.cancel();
      return handle.result().then(() => undefined, (err: unknown) => err);
    });
    expect(failed).toBeInstanceOf(WorkflowFailedError);
    expect((failed as WorkflowFailedError).cause?.name).toBe('CancelledFailure');
  });
});
