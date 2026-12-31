import { ActivityFailure, ApplicationFailure, RetryState, WorkflowExecutionAlreadyStartedError } from '@temporalio/common';
import { landingStarts } from '../testing/landing-starts.js';
import { workFor } from '@koala/engine-core/work-for';
import { WorkflowFailedError, WorkflowNotFoundError, type Client, type WorkflowClient, type WorkflowExecutionDescription, type WorkflowExecutionInfo, type WorkflowHandle } from '@temporalio/client';
import { containing, matching } from '../../platform/lib/test-matchers.js';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { mock } from 'vitest-mock-extended';
import type { Server as SocketServer } from 'socket.io';
import { DependencyDownError, DependencyStates, REOPEN_FIRST_MS, type ClusterMetadata, type DeploymentMetadata, type MemoryIndexReach, type Off, type ProjectMetadata } from '../../platform/index.js';
import { unreportedReach } from '../../platform/testing/memory-index.js';
import { http, HttpResponse, interceptHttp } from '@koala/engine-core/testing/http';
import { memoryDatabase } from '../../platform/testing/memory-database.js';
import { startedFor } from '../../platform/lib/workflow-owner.js';
import { buildPlanAt } from '../../releases/lib/build-plan.js';
import type { ClusterAccess } from './ClusterAccess.js';
import type { ClusterService } from './ClusterService.js';
import { connectToTemporal, TemporalBridge, type TemporalConnect } from './TemporalBridge.js';
import { testDataDir } from '../../platform/testing/data-dir.js';
import type { ToolCallParsers } from '../../models/index.js';

const KEY = 'temporal-bridge-test-key';
const SHA = '8c646f4f20f5fb217793c11ebbab0779f7d26757';
const project = { id: 'proj-1', name: 'notes', ownerId: 'u1', giteaOwner: 'acme', giteaRepo: 'notes', appType: 'gitapp', createdAt: 'then' } as ProjectMetadata;
const envKeys = ['NODE_ENV'] as const;
const originalEnv = Object.fromEntries(envKeys.map((key) => [key, process.env[key]]));

function ownerBrowsers() {
  const io = mock<SocketServer>();
  const told = mock<ReturnType<SocketServer['to']>>();
  io.to.mockReturnValue(told);
  return { io, told };
}

function bridge(options: { io?: SocketServer; clusterService?: ClusterService; memoryIndex?: MemoryIndexReach | Off; dependencies?: DependencyStates } = {}) {
  const db = memoryDatabase();
  const workflow = mock<WorkflowClient>();
  const client = mock<Client>({ workflow });
  const connect = vi.fn<TemporalConnect>(async () => client);
  const instance = new TemporalBridge(db, testDataDir(), options.io, KEY, options.clusterService, { connect, memoryIndex: options.memoryIndex, dependencies: options.dependencies });
  return { db, workflow, client, connect, instance, ready: () => { instance.client = client; return instance; } };
}

const onShared = async () => {
  const access = mock<ClusterAccess>();
  access.handOver.mockResolvedValue({ clusterId: 'c1', reach: { clusterId: 'c1', kind: 'koala' } });
  const clusterService = mock<ClusterService>();
  Object.assign(clusterService, { access });
  const made = bridge({ clusterService });
  await made.db.infrastructure.saveCluster({ id: 'c1', name: 'shared', machineId: 'shared', status: 'healthy' });
  return made;
};

const startedWith = (workflow: ReturnType<typeof mock<WorkflowClient>>) => {
  const [, options] = workflow.start.mock.calls.at(-1) ?? [];
  return options as { workflowId: string; taskQueue: string; args: [Record<string, unknown>]; typedSearchAttributes: unknown } | undefined;
};

beforeEach(() => {
  process.env.NODE_ENV = 'development';
  vi.useFakeTimers();
});
afterEach(() => {
  vi.useRealTimers();
  for (const [key, value] of Object.entries(originalEnv)) { if (value === undefined) delete process.env[key]; else process.env[key] = value; }
});

describe('connecting to Temporal', () => {
  it('is not ready until it has a client, and connects to the address given', async () => {
    const { instance, client, connect } = bridge();
    expect(instance.isReady()).toBe(false);
    expect(await instance.start('temporal.test:7233')).toBe(instance);
    expect(connect).toHaveBeenCalledWith({ address: 'temporal.test:7233' });
    expect(instance.client).toBe(client);
    expect(instance.isReady()).toBe(true);
  });

  it('does not take recovery as done while Temporal cannot be reached, so whoever started it tries again and then follows the runs', async () => {
    const { instance, connect, client } = bridge();
    const unreachable = Object.assign(new Error('14 UNAVAILABLE: No connection established'), { code: 14 });
    connect.mockRejectedValueOnce(unreachable);
    await expect(instance.startActiveWorkflowRecovery()).rejects.toBe(unreachable);
    expect(instance.isReady()).toBe(false);
    await instance.startActiveWorkflowRecovery();
    expect(instance.client).toBe(client);
    await instance.stop();
  });

  it('tells whoever waits to start work once it has connected, and that it never will when the backend stops first', async () => {
    const connecting = bridge().instance;
    const waiting = connecting.connected();
    await connecting.start('temporal.test:7233');
    await expect(waiting).resolves.toBeUndefined();

    const stopped = bridge().instance;
    const never = stopped.connected();
    await stopped.stop();
    await expect(never).rejects.toThrow('the backend stopped before it connected to Temporal, so nothing it was waiting to start will start');
  });

  it('connects to the default address when none is given', async () => {
    const { instance, connect } = bridge();
    await instance.start();
    expect(connect).toHaveBeenCalledWith({});
  });

  it('connects through the same path for anyone who needs a client of their own', async () => {
    const connect = vi.fn<TemporalConnect>(async () => mock<Client>());
    await connectToTemporal('other.test:7233', connect);
    expect(connect).toHaveBeenCalledWith({ address: 'other.test:7233' });
  });
});

describe('reading workflows for the Temporal page', () => {
  const info = (over: Partial<WorkflowExecutionInfo> = {}): WorkflowExecutionInfo => ({
    workflowId: 'w1', runId: 'r1', type: 'AgentRunWorkflow', taskQueue: 'engine', status: { name: 'RUNNING', code: 1 },
    startTime: new Date('2026-11-02T00:00:00Z'), closeTime: undefined, historyLength: 7,
    typedSearchAttributes: startedFor('ann').typedSearchAttributes as never, ...over,
  }) as WorkflowExecutionInfo;

  it('says Temporal is not reachable when the bridge has no client, rather than answering that nothing runs', async () => {
    const { instance } = bridge();
    await expect(instance.listWorkflows()).rejects.toMatchObject({ message: 'Temporal is not reachable', status: 503 });
    await expect(instance.countWorkflows()).rejects.toMatchObject({ status: 503 });
    await expect(instance.describeWorkflow('w1')).rejects.toMatchObject({ status: 503 });
    await expect(instance.getWorkflowHistory('w1')).rejects.toMatchObject({ status: 503 });
  });

  it('lists workflows as summaries, with whose they are, asking for the page size and query given', async () => {
    const { workflow, ready } = bridge();
    workflow.list.mockImplementation((() => (async function* () { yield info(); yield info({ workflowId: 'w2', status: { name: 'COMPLETED', code: 2 }, closeTime: new Date('2026-11-02T01:00:00Z'), typedSearchAttributes: undefined as never }); })()) as never);
    expect(await ready().listWorkflows('KoalaOwner = "ann"', 10)).toEqual([
      { workflowId: 'w1', runId: 'r1', type: 'AgentRunWorkflow', taskQueue: 'engine', status: 'RUNNING', startTime: '2026-11-02T00:00:00.000Z', closeTime: undefined, historyLength: 7, owner: 'ann' },
      expect.objectContaining({ workflowId: 'w2', status: 'COMPLETED', closeTime: '2026-11-02T01:00:00.000Z', owner: undefined }),
    ]);
    expect(workflow.list).toHaveBeenCalledWith({ query: 'KoalaOwner = "ann"', pageSize: 10 });
  });

  it('lists fifty at a time with no query unless told otherwise', async () => {
    const { workflow, ready } = bridge();
    workflow.list.mockImplementation((() => (async function* () { })()) as never);
    await ready().listWorkflows();
    expect(workflow.list).toHaveBeenCalledWith({ pageSize: 50 });
  });

  it('counts workflows for a query', async () => {
    const { workflow, ready } = bridge();
    workflow.count.mockResolvedValue({ count: 12 } as never);
    expect(await ready().countWorkflows('ExecutionStatus="Running"')).toBe(12);
    expect(workflow.count).toHaveBeenCalledWith('ExecutionStatus="Running"');
  });

  it('raises a failure to count or describe with its reason instead of a zero or a missing workflow', async () => {
    const { workflow, ready } = bridge();
    workflow.count.mockRejectedValue(new Error('the visibility store did not answer'));
    workflow.getHandle.mockReturnValue(mock<ReturnType<WorkflowClient['getHandle']>>({
      describe: vi.fn().mockRejectedValue(new Error('deadline on the frontend')),
      fetchHistory: vi.fn().mockRejectedValue(new Error('deadline on the frontend')),
    }));
    const instance = ready();
    await expect(instance.countWorkflows()).rejects.toThrow('the visibility store did not answer');
    await expect(instance.describeWorkflow('w1')).rejects.toThrow('deadline on the frontend');
    await expect(instance.getWorkflowHistory('w1')).rejects.toThrow('deadline on the frontend');
  });

  it('describes a workflow, and answers a workflow Temporal does not have as missing', async () => {
    const { workflow, ready } = bridge();
    const found = mock<ReturnType<WorkflowClient['getHandle']>>();
    found.describe.mockResolvedValue(info() as unknown as WorkflowExecutionDescription);
    workflow.getHandle.calledWith('w1').mockReturnValue(found);
    const gone = mock<ReturnType<WorkflowClient['getHandle']>>();
    gone.describe.mockRejectedValue(new WorkflowNotFoundError('not found', 'w9', undefined));
    gone.fetchHistory.mockRejectedValue(new WorkflowNotFoundError('not found', 'w9', undefined));
    workflow.getHandle.calledWith('w9').mockReturnValue(gone);
    const instance = ready();
    expect(await instance.describeWorkflow('w1')).toMatchObject({ workflowId: 'w1', owner: 'ann' });
    expect(await instance.describeWorkflow('w9')).toBeNull();
    expect(await instance.getWorkflowHistory('w9')).toBeNull();
  });

  it('shows a workflow\'s history as events with the attributes of each, shortened', async () => {
    const { workflow, ready } = bridge();
    const handle = mock<ReturnType<WorkflowClient['getHandle']>>();
    handle.fetchHistory.mockResolvedValue({ events: [
      { eventId: 1, eventType: 1, eventTime: { seconds: 1 }, workflowExecutionStartedEventAttributes: { workflowType: { name: 'AgentRunWorkflow' } } },
      { eventId: 2, eventType: 5, eventTime: { seconds: 2 }, workflowExecutionCompletedEventAttributes: { result: 'x'.repeat(900) } },
      { eventId: 3, eventType: 9 },
    ] } as never);
    workflow.getHandle.mockReturnValue(handle);
    const events = await ready().getWorkflowHistory('w1') as { id: number; type: number; attributes: string | null }[];
    expect(events.map((event) => event.id)).toEqual([1, 2, 3]);
    expect(events[0]?.attributes).toBe('{"workflowType":{"name":"AgentRunWorkflow"}}');
    expect(events[1]?.attributes).toHaveLength(500);
    expect(events[2]?.attributes).toBeNull();
  });
});

describe('a push to a project', () => {
  it('records no build when the commit has nothing to build', async () => {
    const { instance, db, workflow } = bridge();
    instance.planBuild = (_project, sha) => buildPlanAt(async () => null, sha);
    expect(await instance.runPipeline(project, SHA, 'main')).toEqual({ event: 'nothing-to-build', reason: containing('there is no Dockerfile at') });
    expect(await db.releases.getPipelineRuns()).toEqual([]);
    expect(workflow.start).not.toHaveBeenCalled();
  });

  it('refuses anything but a commit hash, or a project with no repository, before it records or runs anything', async () => {
    const { instance, db } = bridge();
    await expect(instance.runPipeline(project, 'main; reboot', 'main')).rejects.toThrow('"main; reboot" is not a commit to build');
    await expect(instance.runPipeline({ ...project, giteaRepo: undefined } as unknown as ProjectMetadata, SHA, 'main')).rejects.toThrow('Project proj-1 has no repository to run a pipeline for.');
    expect(await db.releases.getPipelineRuns()).toEqual([]);
  });

  it('records the build as queued, starts its workflow on the cluster queue as the project\'s owner and tells the browsers', async () => {
    const io = mock<SocketServer>();
    const { ready, db, workflow } = bridge({ io });
    const answer = await ready().runPipeline(project, SHA, 'refs/heads/main');
    if (!('id' in answer)) throw new Error(`no build was started: ${answer.reason}`);
    const deal = answer;
    expect(deal.event).toBe('pipeline-run');
    expect(deal.id).toBe(`pipeline-run-proj-1-${SHA}-1`);
    const [run] = await db.releases.getPipelineRuns();
    expect(run).toMatchObject({ projectId: 'proj-1', commitSha: SHA, ref: 'refs/heads/main', status: 'queued', temporalWorkflowId: deal.id });
    expect(deal.resourceId).toBe(run?.id);
    const started = startedWith(workflow);
    expect(started).toMatchObject({ workflowId: deal.id, taskQueue: 'cluster-ops-queue', args: [{ projectId: 'proj-1', giteaOwner: 'acme', giteaRepo: 'notes', commitSha: SHA, ref: 'refs/heads/main', runId: run?.id }], typedSearchAttributes: startedFor('u1').typedSearchAttributes });
    expect(io.emit).toHaveBeenCalledWith('pipeline-run-updated');
  });

  it('joins a push of the same commit while its build is under way, starting nothing more', async () => {
    const { ready, db, workflow } = bridge();
    const first = await ready().runPipeline(project, SHA, 'refs/heads/main');
    const again = await ready().runPipeline(project, SHA, 'refs/heads/main');
    expect(again).toEqual(first);
    expect(workflow.start).toHaveBeenCalledTimes(1);
    expect(await db.releases.getPipelineRuns()).toHaveLength(1);
  });

  it('keeps a build queued with Temporal\'s state while Temporal does not answer, and starts it when asked to start what waits', async () => {
    const io = mock<SocketServer>();
    const { ready, db, workflow } = bridge({ io });
    workflow.start.mockRejectedValueOnce(new DependencyDownError('temporal', '2026-12-09T10:00:00.000Z', 'it refused the connection (ECONNREFUSED)'));
    const answer = await ready().runPipeline(project, SHA, 'main');
    expect(answer).toMatchObject({ waiting: { dependency: 'temporal', since: '2026-12-09T10:00:00.000Z' } });
    expect((await db.releases.getPipelineRuns())[0]).toMatchObject({ status: 'queued', waiting: { reason: 'it refused the connection (ECONNREFUSED)' } });
    expect((await db.releases.getPipelineRuns())[0]).not.toHaveProperty('temporalWorkflowId');
    await db.projects.saveProjectInfo(project);
    await ready().startAsked();
    const [run] = await db.releases.getPipelineRuns();
    expect(run).toMatchObject({ attempt: 1, status: 'queued', temporalWorkflowId: `pipeline-run-proj-1-${SHA}-1` });
    expect(run).not.toHaveProperty('waiting');
  });

  it('fails a build that waited on Temporal once its project is gone, saying so, and tells the browsers', async () => {
    const io = mock<SocketServer>();
    const { ready, db, workflow } = bridge({ io });
    await db.releases.savePipelineRun({ id: 'gone-run', projectId: 'gone', commitSha: SHA, ref: 'main', attempt: 1, status: 'queued', logFile: '/logs/gone.log', startedAt: 'then' });
    await ready().startAsked();
    expect((await db.releases.getPipelineRuns())[0]).toMatchObject({ status: 'failed', errorMessage: 'the build could not be started: its project is gone' });
    expect(workflow.start).not.toHaveBeenCalled();
    expect(io.emit).toHaveBeenCalledWith('pipeline-run-updated');
  });

  it('starts what waited each time Temporal, the database or a cluster answers again', async () => {
    const { ready, db, workflow } = bridge();
    workflow.start.mockRejectedValueOnce(new DependencyDownError('temporal', '2026-12-09T10:00:00.000Z', 'it refused the connection (ECONNREFUSED)'));
    await ready().runPipeline(project, SHA, 'main');
    await db.projects.saveProjectInfo(project);
    const heard = new Map<string, () => Promise<void> | void>();
    ready().startAskedWhenAnswering({ whenAnswering: (dependency, then) => { heard.set(dependency, then); } });
    expect([...heard.keys()]).toEqual(['temporal', 'mongo', 'cluster']);
    await heard.get('cluster')!();
    expect((await db.releases.getPipelineRuns())[0]).toMatchObject({ status: 'queued', temporalWorkflowId: `pipeline-run-proj-1-${SHA}-1` });
  });

  it('stops a build withdrawn before its start landed, and names nothing for it', async () => {
    const { ready, db, workflow } = bridge();
    const { cancelled, atStart, release } = landingStarts(workflow);
    const building = ready().runPipeline(project, SHA, 'main');
    await atStart;
    const run = (await db.releases.getPipelineRuns())[0]!;
    expect(await ready().withdrawBuild(project, run)).toBe('withdrawn');
    release();
    expect(await building).toMatchObject({ failed: 'the build was withdrawn as it started, so it was stopped' });
    expect(cancelled).toEqual([`pipeline-run-proj-1-${SHA}-1`]);
    expect(await db.releases.getPipelineRuns()).toEqual([]);
  });

  it('asks again only for a build Temporal refused or that failed, never one that built', async () => {
    const { ready, db } = bridge();
    const run = { id: `proj-1-${SHA}-1`, projectId: 'proj-1', commitSha: SHA, ref: 'main', attempt: 1, status: 'succeeded' as const, startedAt: 't', temporalWorkflowId: `pipeline-run-proj-1-${SHA}-1` };
    await db.releases.savePipelineRun(run);
    await expect(ready().askBuildAgain(project, run)).rejects.toMatchObject({ status: 409 });
  });

  it('builds a commit again in a new attempt once its build ended, keeping the earlier build, and names an attempt that already ran rather than running it again', async () => {
    const { ready, db, workflow } = bridge();
    await db.releases.savePipelineRun({ id: `proj-1-${SHA}-1`, projectId: 'proj-1', commitSha: SHA, ref: 'refs/heads/main', attempt: 1, status: 'failed', errorMessage: 'the build failed', temporalWorkflowId: `pipeline-run-proj-1-${SHA}-1`, startedAt: 't' });
    expect(await ready().runPipeline(project, SHA, 'refs/heads/main')).toMatchObject({ id: `pipeline-run-proj-1-${SHA}-2`, resourceId: `proj-1-${SHA}-2`, event: 'pipeline-run' });
    expect(workflow.start.mock.calls[0]?.[1]).toMatchObject({ workflowId: `pipeline-run-proj-1-${SHA}-2`, workflowIdReusePolicy: 'REJECT_DUPLICATE', workflowIdConflictPolicy: 'USE_EXISTING' });
    const runs = new Map((await db.releases.getPipelineRuns()).map((run) => [run.id, run]));
    expect(runs.get(`proj-1-${SHA}-1`)).toMatchObject({ status: 'failed', errorMessage: 'the build failed' });
    expect(runs.get(`proj-1-${SHA}-2`)).toMatchObject({ attempt: 2, status: 'queued', temporalWorkflowId: `pipeline-run-proj-1-${SHA}-2` });
    await db.releases.savePipelineRun({ id: `proj-1-${SHA}-3`, projectId: 'proj-1', commitSha: SHA, ref: 'main', attempt: 3, status: 'queued', logFile: '/logs/build.log', startedAt: 't' });
    workflow.start.mockRejectedValue(new WorkflowExecutionAlreadyStartedError('Workflow execution already started', `pipeline-run-proj-1-${SHA}-3`, 'executePipelineRunWorkflow'));
    await db.projects.saveProjectInfo(project);
    await ready().startAsked();
    expect(workflow.start.mock.calls.at(-1)?.[1]).toMatchObject({ workflowId: `pipeline-run-proj-1-${SHA}-3`, workflowIdReusePolicy: 'REJECT_DUPLICATE' });
    expect((await db.releases.getPipelineRuns()).find((run) => run.id === `proj-1-${SHA}-3`)).toMatchObject({ status: 'queued', temporalWorkflowId: `pipeline-run-proj-1-${SHA}-3` });
  });

  it('gives two pushes of a commit whose build failed one new attempt between them', async () => {
    const { ready, db, workflow } = bridge();
    await db.releases.savePipelineRun({ id: `proj-1-${SHA}-1`, projectId: 'proj-1', commitSha: SHA, ref: 'main', attempt: 1, status: 'failed', temporalWorkflowId: `pipeline-run-proj-1-${SHA}-1`, startedAt: 't' });
    const [first, second] = await Promise.all([ready().runPipeline(project, SHA, 'main'), ready().runPipeline(project, SHA, 'main')]);
    expect(first).toMatchObject({ id: `pipeline-run-proj-1-${SHA}-2` });
    expect(second).toMatchObject({ id: `pipeline-run-proj-1-${SHA}-2` });
    expect((await db.releases.getPipelineRuns()).map((run) => run.id).sort()).toEqual([`proj-1-${SHA}-1`, `proj-1-${SHA}-2`]);
    expect(new Set(workflow.start.mock.calls.map(([, options]) => options.workflowId))).toEqual(new Set([`pipeline-run-proj-1-${SHA}-2`]));
  });

  it('answers a push of a commit that built with that build, building nothing again', async () => {
    const { ready, db, workflow } = bridge();
    await db.releases.savePipelineRun({ id: `proj-1-${SHA}-1`, projectId: 'proj-1', commitSha: SHA, ref: 'main', attempt: 1, status: 'succeeded', imageTag: 'reg/acme/notes:abc', temporalWorkflowId: `pipeline-run-proj-1-${SHA}-1`, startedAt: 't' });
    expect(await ready().runPipeline(project, SHA, 'main')).toMatchObject({ id: `pipeline-run-proj-1-${SHA}-1`, resourceId: `proj-1-${SHA}-1` });
    expect(workflow.start).not.toHaveBeenCalled();
    expect(await db.releases.getPipelineRuns()).toHaveLength(1);
  });

  it('answers Build again on an earlier failed build with the attempt already under way, starting no second build', async () => {
    const { ready, db, workflow } = bridge();
    const failed = { id: `proj-1-${SHA}-1`, projectId: 'proj-1', commitSha: SHA, ref: 'main', attempt: 1, status: 'failed' as const, startedAt: 't', temporalWorkflowId: `pipeline-run-proj-1-${SHA}-1` };
    await db.releases.savePipelineRun(failed);
    await db.releases.savePipelineRun({ id: `proj-1-${SHA}-2`, projectId: 'proj-1', commitSha: SHA, ref: 'main', attempt: 2, status: 'running', startedAt: 't', temporalWorkflowId: `pipeline-run-proj-1-${SHA}-2` });
    expect(await ready().askBuildAgain(project, failed)).toMatchObject({ id: `pipeline-run-proj-1-${SHA}-2`, resourceId: `proj-1-${SHA}-2` });
    expect(workflow.start).not.toHaveBeenCalled();
  });

  it('builds a failed build again in a new attempt when asked to', async () => {
    const { ready, db } = bridge();
    const failed = { id: `proj-1-${SHA}-1`, projectId: 'proj-1', commitSha: SHA, ref: 'main', attempt: 1, status: 'failed' as const, startedAt: 't', temporalWorkflowId: `pipeline-run-proj-1-${SHA}-1` };
    await db.releases.savePipelineRun(failed);
    expect(await ready().askBuildAgain(project, failed)).toMatchObject({ id: `pipeline-run-proj-1-${SHA}-2` });
  });

  it('shows a build Temporal refused for good as refused with why, in Needs attention too, says so to the push, and tries it again when the commit is pushed again', async () => {
    const { ready, db, workflow } = bridge();
    await db.projects.saveProjectInfo(project);
    workflow.start.mockRejectedValue(Object.assign(new Error('namespace koala-x is not found'), { status: 404 }));
    expect(await ready().runPipeline(project, SHA, 'main')).toMatchObject({ failed: containing('the build could not be started: namespace koala-x is not found') });
    const [run] = await db.releases.getPipelineRuns();
    expect(run).toMatchObject({ status: 'queued', refused: { why: containing('the build could not be started: namespace koala-x is not found') } });
    expect(run).not.toHaveProperty('temporalWorkflowId');
    expect((await db.projects.getProjects())[0]?.lastBuildStatus).not.toBe('failed');
    expect(await db.infrastructure.getWorkFailures('u1')).toEqual([expect.objectContaining({ workflowId: `pipeline-run-proj-1-${SHA}-1`, reason: containing('namespace koala-x is not found') })]);
    await ready().startAsked();
    expect(workflow.start).toHaveBeenCalledTimes(1);
    workflow.start.mockResolvedValue(undefined as never);
    await ready().runPipeline(project, SHA, 'main');
    expect((await db.releases.getPipelineRuns())[0]).toMatchObject({ status: 'queued', temporalWorkflowId: `pipeline-run-proj-1-${SHA}-1` });
    expect((await db.releases.getPipelineRuns())[0]).not.toHaveProperty('refused');
  });

  it('starts the build as work for its project, so deleting the project refuses and stops what the build still does', async () => {
    const { ready, workflow } = bridge();
    let during: unknown;
    workflow.start.mockImplementation((async () => { during = workFor(); return mock(); }) as never);
    await ready().runPipeline(project, SHA, 'main');
    expect(during).toEqual({ project: 'proj-1' });
  });

  it('marks the project\'s last build queued', async () => {
    const { ready, db } = bridge();
    await db.projects.saveProjectInfo(project);
    await ready().runPipeline(project, SHA, 'main');
    expect((await db.projects.getProjects()).find((entry) => entry.id === 'proj-1')?.lastBuildStatus).toBe('queued');
  });
});

describe('changing an app\'s config', () => {
  const stored = (over: Partial<DeploymentMetadata> = {}): DeploymentMetadata => ({ id: 'd1', name: 'model', clusterId: 'c1', strategy: 'helm', status: 'running', appType: 'tabbyapi', ownerId: 'ann', deploymentId: 'd1a2b3c4', ...over });

  it('says the deployment is not found when there is none', async () => {
    const { ready } = bridge();
    await expect(ready().updateConfigAndSync('nope', {})).rejects.toThrow('DeploymentMetadata not found (updateConfigAndSync)');
  });

  it('saves the settings merged into what the app had, then starts the sync workflow as its owner', async () => {
    const { ready, db, workflow } = await onShared();
    await db.infrastructure.saveDeploymentInfo(stored({ storage: { data: '10Gi', cache: '5Gi' }, appSettings: { a: '1', b: '2' }, tabbyMaxSeqLen: 4096 }));
    const deal = await ready().updateConfigAndSync('d1', { appSettings: { b: '3' }, tabbyMaxSeqLen: 8192 });
    expect(deal.event).toBe('config-sync');
    expect(deal.id).toBe('app-d1-1');
    const [saved] = await db.infrastructure.getDeployments();
    expect(saved).toMatchObject({ storage: { data: '10Gi', cache: '5Gi' }, appSettings: { a: '1', b: '3' }, tabbyMaxSeqLen: 8192, status: 'deploying', temporalWorkflowId: deal.id });
    expect(startedWith(workflow)).toMatchObject({ workflowId: deal.id, taskQueue: 'cluster-ops-queue', args: [{ name: 'model', clusterName: 'shared', reach: { clusterId: 'c1', kind: 'koala' }, tabbyMaxSeqLen: 8192, storage: { data: '10Gi', cache: '5Gi' } }], typedSearchAttributes: startedFor('ann').typedSearchAttributes });
  });

  it('keeps a size asked with the settings as asked, applying it with them, so the app\'s size is still the one it had until the apply succeeds', async () => {
    const { ready, db, workflow } = await onShared();
    await db.infrastructure.saveDeploymentInfo(stored({ storage: { data: '10Gi', cache: '5Gi' }, tabbyMaxSeqLen: 4096 }));
    const deal = await ready().updateConfigAndSync('d1', { storage: { data: '20Gi' }, tabbyMaxSeqLen: 8192 });
    expect(deal.event).toBe('disk-resize');
    const [saved] = await db.infrastructure.getDeployments();
    expect(saved).toMatchObject({ storage: { data: '10Gi', cache: '5Gi' }, tabbyMaxSeqLen: 8192, followedFor: { action: 'app-resize', newStorage: { data: '20Gi' } } });
    expect(startedWith(workflow)).toMatchObject({ workflowId: deal.id, args: [{ tabbyMaxSeqLen: 8192, storage: { data: '20Gi', cache: '5Gi' } }] });
  });

  it('is the one way a resize asked on its own goes too', async () => {
    const { ready, db, workflow } = await onShared();
    await db.infrastructure.saveDeploymentInfo(stored({ storage: { data: '10Gi' } }));
    const deal = await ready().resizeDisk('d1', { data: '20Gi' });
    expect(deal.event).toBe('disk-resize');
    expect((await db.infrastructure.getDeployments())[0]).toMatchObject({ storage: { data: '10Gi' }, followedFor: { action: 'app-resize', newStorage: { data: '20Gi' } } });
    expect(startedWith(workflow)).toMatchObject({ args: [{ storage: { data: '20Gi' }, growing: { data: '20Gi' } }] });
  });

  it('tells the apply which disk was asked to grow only when one was, so a change of settings grows none', async () => {
    const { ready, db, workflow } = await onShared();
    await db.infrastructure.saveDeploymentInfo(stored({ storage: { data: '10Gi' } }));
    await ready().updateConfigAndSync('d1', { tabbyMaxSeqLen: 8192 });
    expect(startedWith(workflow)?.args[0]).not.toHaveProperty('growing');
  });

  it('applies the settings asked with a resize even when the resize is refused, and starts nothing after a refused resize that changed no setting', async () => {
    const why = 'data of model stays 10Gi: shared keeps it on the storage class local-path, which does not let a volume grow';
    const refused = () => {
      const run = mock<WorkflowHandle>();
      run.result.mockImplementation(async () => { throw new WorkflowFailedError('Workflow execution failed', new ActivityFailure('Activity task failed', 'SyncConfigActivity', '1', RetryState.NON_RETRYABLE_FAILURE, 'worker', ApplicationFailure.nonRetryable(why, 'VolumeCannotChange')), RetryState.NON_RETRYABLE_FAILURE); });
      run.describe.mockResolvedValue({ status: { name: 'FAILED' } } as WorkflowExecutionDescription);
      return run;
    };
    const underway = () => mock<WorkflowHandle>({ result: () => new Promise(() => undefined) });
    for (const [patch, started] of [
      [{ storage: { data: '20Gi' }, tabbyMaxSeqLen: 8192 }, ['app-d1-1', 'app-d1-2']],
      [{ storage: { data: '20Gi' }, tabbyMaxSeqLen: 4096 }, ['app-d1-1']],
    ] as const) {
      const { ready, db, workflow } = await onShared();
      await db.infrastructure.saveDeploymentInfo(stored({ storage: { data: '10Gi' }, tabbyMaxSeqLen: 4096 }));
      workflow.getHandle.mockImplementation((id) => (id === 'app-d1-1' ? refused() : underway()) as never);
      const instance = ready();
      await instance.updateConfigAndSync('d1', patch);
      const resizing = (await db.infrastructure.getDeployments())[0]!;
      await instance.follow('app-d1-1', 'app-resize', 'd1', 'model', resizing);
      expect(workflow.start.mock.calls.map(([, options]) => options.workflowId)).toEqual(started);
      const [after] = await db.infrastructure.getDeployments();
      expect(after).toMatchObject({ status: started.length === 2 ? 'deploying' : 'running', storage: { data: '10Gi' }, resizeRefused: { asked: { data: '20Gi' }, why } });
      if (started.length === 2) expect(startedWith(workflow)?.args[0]).toMatchObject({ tabbyMaxSeqLen: 8192, storage: { data: '10Gi' } });
    }
  });
});

describe('deciding a vLLM app\'s tool calling for a deploy', () => {
  it('asks the tool call parsers it was given, and says plainly when it was given none', async () => {
    const toolCalling = mock<Pick<ToolCallParsers, 'decide' | 'pick'>>();
    toolCalling.decide.mockResolvedValue({ enabled: true, parser: 'hermes' } as never);
    toolCalling.pick.mockResolvedValue({ source: 'template', parser: 'hermes', sourceLabel: 'from its chat template', image: 'vllm', cached: false, availableParsers: [] } as never);
    const given = new TemporalBridge(memoryDatabase(), testDataDir(), undefined, KEY, undefined, { toolCalling });
    const app = { vllmModel: 'Qwen/Qwen2.5-0.5B-Instruct' } as never;
    expect(await given.appDeployDeps().toolCalling.decide(app, { newApp: true, ownerId: 'u1' })).toEqual({ enabled: true, parser: 'hermes' });
    expect(toolCalling.decide).toHaveBeenCalledWith(app, { newApp: true, ownerId: 'u1' });
    expect(await given.appDeployDeps().toolCalling.pick('Qwen/Qwen2.5-0.5B-Instruct', { ownerId: 'u1', appType: 'vllm' })).toMatchObject({ source: 'template', parser: 'hermes' });
    expect(toolCalling.pick).toHaveBeenCalledWith('Qwen/Qwen2.5-0.5B-Instruct', { ownerId: 'u1', appType: 'vllm' });
    const none = new TemporalBridge(memoryDatabase(), testDataDir(), undefined, KEY);
    await expect(none.appDeployDeps().toolCalling.decide(app, { newApp: true, ownerId: 'u1' })).rejects.toThrow('a vLLM app\'s tool calling is decided by the tool call parsers, and this bridge was given none');
    await expect(none.appDeployDeps().toolCalling.pick('Qwen/Qwen2.5-0.5B-Instruct', { ownerId: 'u1', appType: 'vllm' })).rejects.toThrow('a vLLM app\'s tool calling is decided by the tool call parsers, and this bridge was given none');
  });
});

describe('following work to its end', () => {
  const closing = (ends: () => Promise<unknown>, status: string) => {
    const run = mock<WorkflowHandle>();
    run.result.mockImplementation(ends);
    run.describe.mockResolvedValue({ status: { name: status } } as WorkflowExecutionDescription);
    return run;
  };
  const deploying = { id: 'd1', name: 'shop', clusterId: 'c1', strategy: 'helm', status: 'deploying', temporalWorkflowId: 'wf-1', ownerId: 'u1' } as DeploymentMetadata;
  const statusOf = async (db: ReturnType<typeof bridge>['db'], id: string) => (await db.infrastructure.getDeployments()).find((dep) => dep.id === id)?.status;
  const firstFollowed = (instance: TemporalBridge) => {
    const original = instance.follow.bind(instance);
    let heard!: (first: { following: Promise<void> }) => void;
    const followed = new Promise<{ following: Promise<void> }>((resolve) => { heard = resolve; });
    const spy = vi.spyOn(instance, 'follow').mockImplementation((...args) => { const following = original(...args); heard({ following }); return following; });
    return { followed, spy };
  };

  it('marks an app running once Temporal says the workflow deploying it completed, and tells its owner\'s browsers', async () => {
    const { io, told } = ownerBrowsers();
    const { db, workflow, ready } = bridge({ io });
    workflow.getHandle.mockReturnValue(closing(async () => ({}), 'COMPLETED') as never);
    await db.infrastructure.saveDeployment(deploying);

    await ready().follow('wf-1', 'app-deploy', 'd1', 'shop', deploying);

    expect(await statusOf(db, 'd1')).toBe('running');
    expect(io.to).toHaveBeenCalledWith('user:u1');
    expect(told.emit).toHaveBeenCalledWith('deployment-updated');
    expect(io.emit).not.toHaveBeenCalledWith('deployment-updated');
  });

  it('says an app was put on its cluster once its deploy, resize or settings change completed, so its address is placed again, and never when one failed', async () => {
    for (const action of ['app-deploy', 'app-resize', 'app-sync-config'] as const) {
      for (const [ends, closed, heard] of [[async () => ({}), 'COMPLETED', ['d1 running']], [async () => { throw new Error('the disk is full'); }, 'FAILED', []]] as const) {
        const { db, workflow, ready } = bridge();
        await db.infrastructure.saveDeployment(deploying);
        workflow.getHandle.mockReturnValue(closing(ends, closed) as never);
        const following = ready();
        const applied: string[] = [];
        const read: Promise<void>[] = [];
        following.onAppApplied = (id) => { read.push(statusOf(db, id).then((status) => { applied.push(`${id} ${status}`); })); };
        await following.follow('wf-1', action, 'd1', 'shop', deploying);
        await Promise.all(read);
        expect(applied, `${action} ${closed}`).toEqual(heard);
      }
    }
  });

  it('keeps what was written about the app while its job ran, its sign-in set up and its address with it, however the job ended', async () => {
    const began = { ...deploying, signInStatus: 'waiting', signInReason: 'sign-in through Koala is set up once the app has an address', localExposureUrl: 'http://shop.localhost:8000', isExposedLocally: true, storage: { '/media': '20Gi' }, webuiEnableWebSearch: false } as DeploymentMetadata;
    const meanwhile = { signInStatus: 'applied', signInReason: '', localExposureUrl: 'http://shop-2.localhost:8000', webuiEnableWebSearch: true } as const;
    const refused = async () => { throw new WorkflowFailedError('Workflow execution failed', new ActivityFailure('Activity task failed', 'SyncConfigActivity', '1', RetryState.NON_RETRYABLE_FAILURE, 'w', ApplicationFailure.nonRetryable('its disk would be lost', 'DiskWouldBeLost')), RetryState.NON_RETRYABLE_FAILURE); };
    for (const action of ['app-deploy', 'app-resize', 'app-sync-config'] as const) {
      for (const [ends, closed, status] of [
        [async () => ({ workload: 'healthy', workloadReason: '' }), 'COMPLETED', 'running'],
        [async () => { throw new Error('the disk is full'); }, 'FAILED', 'failed'],
        [refused, 'FAILED', 'unhealthy'],
        [async () => ({}), 'TERMINATED', 'failed'],
      ] as const) {
        const { db, workflow, ready } = bridge();
        const followed = { ...began, followedFor: { workflowId: 'wf-1', action, statusBefore: 'unhealthy', ...(action === 'app-resize' ? { newStorage: { '/media': '50Gi' } } : {}) } } as DeploymentMetadata;
        await db.infrastructure.saveDeployment({ ...followed, ...meanwhile });
        workflow.getHandle.mockReturnValue(closing(ends, closed) as never);
        await ready().follow('wf-1', action, 'd1', 'shop', followed);
        expect((await db.infrastructure.getDeployments())[0], `${action} ${closed} ${status}`).toMatchObject({ ...meanwhile, status });
      }
    }
  });

  it('brings back no app that was removed while its job ran', async () => {
    const { db, workflow, ready } = bridge();
    workflow.getHandle.mockReturnValue(closing(async () => ({}), 'COMPLETED') as never);
    await ready().follow('wf-1', 'app-deploy', 'd1', 'shop', deploying);
    expect(await db.infrastructure.getDeployments()).toEqual([]);
  });

  describe('a resize', () => {
    const resizing = { ...deploying, storage: { '/media': '20Gi' }, followedFor: { workflowId: 'wf-1', action: 'app-resize', newStorage: { '/media': '50Gi' }, statusBefore: 'running' } } as DeploymentMetadata;
    const ended = (failure: ApplicationFailure) => async () => { throw new WorkflowFailedError('Workflow execution failed', new ActivityFailure('Activity task failed', 'SyncConfigActivity', '1', RetryState.NON_RETRYABLE_FAILURE, 'worker', failure), RetryState.NON_RETRYABLE_FAILURE); };
    const stored = async (db: ReturnType<typeof bridge>['db']) => (await db.infrastructure.getDeployments()).find((entry) => entry.id === 'd1');

    it('refused leaves the app as it was, at the size it had, with the refusal as the resize\'s own outcome', async () => {
      const why = '/media of shop stays 20Gi: desk keeps it on the storage class local-path, which does not let a volume grow';
      const { db, workflow, ready } = bridge();
      await db.infrastructure.saveDeployment(resizing);
      workflow.getHandle.mockReturnValue(closing(ended(ApplicationFailure.nonRetryable(why, 'VolumeCannotChange')), 'FAILED') as never);
      await ready().follow('wf-1', 'app-resize', 'd1', 'shop', resizing);
      const after = await stored(db);
      expect(after).toMatchObject({ status: 'running', storage: { '/media': '20Gi' }, resizeRefused: { asked: { '/media': '50Gi' }, why } });
      expect(after).not.toHaveProperty('failure');
    });

    it('refused because applying it would delete a disk leaves the app running too', async () => {
      const { db, workflow, ready } = bridge();
      await db.infrastructure.saveDeployment(resizing);
      workflow.getHandle.mockReturnValue(closing(ended(ApplicationFailure.nonRetryable('shop keeps jellyfin-media-pvc on desk', 'DiskWouldBeLost')), 'FAILED') as never);
      await ready().follow('wf-1', 'app-resize', 'd1', 'shop', resizing);
      expect(await stored(db)).toMatchObject({ status: 'running', resizeRefused: { why: 'shop keeps jellyfin-media-pvc on desk' } });
    });

    it('refused because the Nextcloud is from before Koala signed people in to it leaves the app running too', async () => {
      const { db, workflow, ready } = bridge();
      await db.infrastructure.saveDeployment(resizing);
      workflow.getHandle.mockReturnValue(closing(ended(ApplicationFailure.nonRetryable('shop runs an earlier Nextcloud', 'NextcloudBeforeRoot')), 'FAILED') as never);
      await ready().follow('wf-1', 'app-resize', 'd1', 'shop', resizing);
      expect(await stored(db)).toMatchObject({ status: 'running', resizeRefused: { why: 'shop runs an earlier Nextcloud' } });
    });

    it('that grows the disk drops a refusal from before', async () => {
      const { db, workflow, ready } = bridge();
      const refusedBefore = { ...resizing, resizeRefused: { asked: { '/media': '30Gi' }, why: 'no', at: 't0' } } as DeploymentMetadata;
      await db.infrastructure.saveDeployment(refusedBefore);
      workflow.getHandle.mockReturnValue(closing(async () => ({ workload: 'healthy', workloadReason: '' }), 'COMPLETED') as never);
      await ready().follow('wf-1', 'app-resize', 'd1', 'shop', refusedBefore);
      const after = await stored(db);
      expect(after).toMatchObject({ status: 'running', storage: { '/media': '50Gi' } });
      expect(after).not.toHaveProperty('resizeRefused');
    });

    it('that failed on its way says the app failed, with why', async () => {
      const { db, workflow, ready } = bridge();
      await db.infrastructure.saveDeployment(resizing);
      workflow.getHandle.mockReturnValue(closing(ended(ApplicationFailure.nonRetryable('terraform could not reach the cluster', 'TerraformFailed')), 'FAILED') as never);
      await ready().follow('wf-1', 'app-resize', 'd1', 'shop', resizing);
      expect(await stored(db)).toMatchObject({ status: 'failed', failure: 'terraform could not reach the cluster', storage: { '/media': '20Gi' } });
    });
  });

  describe('a deploy or a settings change Koala refused before it touched the app', () => {
    const NAMED_JOBS = [['app-deploy', 'DiskWouldBeLost'], ['app-sync-config', 'DiskWouldBeLost'], ['app-sync-config', 'NextcloudBeforeRoot']] as const;
    const why = 'shop keeps jellyfin-media-pvc on desk, so nothing was changed';
    const refusing = async (action: 'app-deploy' | 'app-sync-config', type: string, statusBefore: DeploymentMetadata['status'], over: Partial<DeploymentMetadata> = {}) => {
      const { db, workflow, ready } = await onShared();
      const job: DeploymentMetadata = { ...deploying, appType: 'jellyfin', deploymentId: 'd1-stack', generation: 4, temporalWorkflowId: 'app-d1-4', followedFor: { workflowId: 'app-d1-4', action, statusBefore } };
      await db.infrastructure.saveDeployment({ ...job, ...over });
      const failure = new ActivityFailure('Activity task failed', action, '1', RetryState.NON_RETRYABLE_FAILURE, 'worker', ApplicationFailure.nonRetryable(why, type));
      workflow.getHandle.mockReturnValue(closing(async () => { throw new WorkflowFailedError('Workflow execution failed', failure, RetryState.NON_RETRYABLE_FAILURE); }, 'FAILED') as never);
      const instance = ready();
      await instance.follow('app-d1-4', action, 'd1', 'shop', job);
      return { instance, workflow, after: async () => (await db.infrastructure.getDeployments()).find((entry) => entry.id === 'd1') };
    };

    it.each(NAMED_JOBS)('leaves the app running and shows the %s refused with why, for %s', async (action, type) => {
      const { after } = await refusing(action, type, 'running');
      expect(await after()).toMatchObject({ status: 'running', asked: { action, refused: { why } } });
      expect(await after()).not.toHaveProperty('failure');
    });

    it('starts a new job when it is asked again, not the one that ended', async () => {
      const { instance, workflow, after } = await refusing('app-sync-config', 'DiskWouldBeLost', 'running');
      workflow.getHandle.mockReturnValue(mock<WorkflowHandle>({ result: () => new Promise(() => undefined) }) as never);
      await instance.askAgain('d1');
      expect(workflow.start.mock.calls.map(([, options]) => options.workflowId)).toEqual(['app-d1-5']);
      expect(await after()).toMatchObject({ status: 'deploying', temporalWorkflowId: 'app-d1-5', followedFor: { action: 'app-sync-config', statusBefore: 'running' } });
      expect(await after()).not.toHaveProperty('asked');
    });

    it('can be withdrawn, which leaves the app running with nothing asked', async () => {
      const { instance, workflow, after } = await refusing('app-sync-config', 'DiskWouldBeLost', 'running');
      workflow.getHandle.mockReturnValue({ cancel: async () => { throw new WorkflowNotFoundError('not found', 'app-d1-5', undefined); } } as never);
      expect(await instance.withdrawAsk('d1')).toBe('withdrawn');
      expect(await after()).toMatchObject({ status: 'running' });
      expect(await after()).not.toHaveProperty('asked');
    });

    it('keeps a removal asked for meanwhile, rather than putting the refusal in its place', async () => {
      const removal = { action: 'app-destroy', generation: 5, at: 't', logPath: '/l' } as const;
      const { after } = await refusing('app-sync-config', 'DiskWouldBeLost', 'running', { asked: removal });
      expect(await after()).toMatchObject({ status: 'running', asked: removal });
    });

    it('still says an app failed that was never up, or whose work failed on its way', async () => {
      expect(await (await refusing('app-deploy', 'DiskWouldBeLost', 'deploying')).after()).toMatchObject({ status: 'failed', failure: why });
      const failed = await (await refusing('app-sync-config', 'TerraformFailed', 'running')).after();
      expect(failed).toMatchObject({ status: 'failed', failure: why });
      expect(failed).not.toHaveProperty('asked');
    });
  });

  it('keeps why an app failed on it, and clears it when a later deploy of it succeeds', async () => {
    const { db, workflow, ready } = bridge();
    await db.infrastructure.saveDeployment({ ...deploying, failure: 'the GPUs could not be readied' });
    workflow.getHandle.mockReturnValue(closing(async () => ({}), 'COMPLETED') as never);
    await ready().follow('wf-1', 'app-deploy', 'd1', 'shop', deploying);
    const stored = (await db.infrastructure.getDeployments()).find((entry) => entry.id === 'd1');
    expect(stored?.status).toBe('running');
    expect(stored).not.toHaveProperty('failure');
  });

  it('keeps a model server Koala stopped as not running, with why and that it was stopped, until a later deploy of it runs', async () => {
    const { db, workflow, ready } = bridge();
    await db.infrastructure.saveDeployment(deploying);
    workflow.getHandle.mockReturnValue(closing(async () => ({ workload: 'unhealthy', workloadReason: 'the model server ran out of GPU memory while warming up', serverStopped: true }), 'COMPLETED') as never);
    await ready().follow('wf-1', 'app-deploy', 'd1', 'shop', deploying);
    expect((await db.infrastructure.getDeployments()).find((entry) => entry.id === 'd1')).toMatchObject({ status: 'unhealthy', healthReason: 'the model server ran out of GPU memory while warming up', serverStopped: true });

    const again = mock<WorkflowHandle>();
    again.result.mockResolvedValue({ workload: 'healthy', workloadReason: '' });
    again.describe.mockResolvedValue({ status: { name: 'COMPLETED' } } as WorkflowExecutionDescription);
    workflow.getHandle.mockReturnValue(again as never);
    await db.infrastructure.saveDeployment({ ...deploying, temporalWorkflowId: 'wf-2' });
    await ready().follow('wf-2', 'app-deploy', 'd1', 'shop', { ...deploying, temporalWorkflowId: 'wf-2' });
    expect((await db.infrastructure.getDeployments()).find((entry) => entry.id === 'd1')).toMatchObject({ status: 'running', serverStopped: false });
  });

  it('keeps an app running, with why a part of it does not run yet, once its deploy ended so', async () => {
    const { db, workflow, ready } = bridge();
    await db.infrastructure.saveDeployment(deploying);
    workflow.getHandle.mockReturnValue(closing(async () => ({ workload: 'healthy', workloadReason: 'photo recognition is still starting: containers not ready yet' }), 'COMPLETED') as never);
    await ready().follow('wf-1', 'app-deploy', 'd1', 'shop', deploying);
    expect((await db.infrastructure.getDeployments()).find((entry) => entry.id === 'd1')).toMatchObject({ status: 'running', healthReason: 'photo recognition is still starting: containers not ready yet' });
  });

  it('shows no more of a model server\'s start once its deploy ended, running or failed', async () => {
    const startup = { phase: 'compiling' as const };
    for (const [ends, closed, status] of [[async () => ({}), 'COMPLETED', 'running'], [async () => { throw new Error('ran out of GPU memory while starting'); }, 'FAILED', 'failed']] as const) {
      const { db, workflow, ready } = bridge();
      await db.infrastructure.saveDeployment({ ...deploying, startup });
      workflow.getHandle.mockReturnValue(closing(ends, closed) as never);
      await ready().follow('wf-1', 'app-deploy', 'd1', 'shop', { ...deploying, startup });
      const stored = (await db.infrastructure.getDeployments()).find((entry) => entry.id === 'd1');
      expect(stored?.status).toBe(status);
      expect(stored).not.toHaveProperty('startup');
    }
  });

  it('removes an app once the workflow destroying it ends, tells its owner\'s browsers, and a model it served is nobody\'s default any more', async () => {
    const { io, told } = ownerBrowsers();
    const { db, workflow, ready } = bridge({ io });
    const person = { email: 'u1@example.com', twoFactorEnabled: false, emailVerified: true, createdAt: '2026-11-01T00:00:00Z' };
    await db.accounts.saveUser({ id: 'u1', ...person, defaultModelId: 'd1' });
    await db.accounts.saveUser({ id: 'u2', ...person, email: 'u2@example.com', defaultModelId: 'd2' });
    await db.infrastructure.saveDeployment({ ...deploying, status: 'destroying', appType: 'vllm' });
    workflow.getHandle.mockReturnValue(closing(async () => ({}), 'COMPLETED') as never);
    await ready().follow('wf-1', 'app-destroy', 'd1', 'shop', deploying);
    expect(await statusOf(db, 'd1')).toBeUndefined();
    expect(io.to).toHaveBeenCalledWith('user:u1');
    expect(told.emit).toHaveBeenCalledWith('resource-destroyed', { id: 'd1', type: 'deployment', name: 'shop' });
    expect((await db.accounts.getUserById('u1'))?.defaultModelId).toBeUndefined();
    expect((await db.accounts.getUserById('u2'))?.defaultModelId).toBe('d2');
  });

  it('takes a workflow Temporal does not have as failed', async () => {
    const { db, workflow, ready } = bridge();
    workflow.getHandle.mockReturnValue(closing(async () => { throw new WorkflowNotFoundError('not found', 'wf-1', undefined); }, 'COMPLETED') as never);
    await db.infrastructure.saveDeployment(deploying);

    await ready().follow('wf-1', 'app-deploy', 'd1', 'shop', deploying);

    expect(await statusOf(db, 'd1')).toBe('failed');
  });

  const temporalGone = (): Error => Object.assign(new Error('14 UNAVAILABLE: connection refused'), { code: 14 });
  const mongoGone = (): Error => Object.assign(new Error('connection to 127.0.0.1:27017 closed'), { name: 'MongoNetworkError' });
  const statesOf = () => new DependencyStates({ process: 'backend', described: ['mongo', 'temporal'], log: () => undefined });

  it('follows a workflow again once Temporal answers again after losing it, and records how it ended', async () => {
    const dependencies = statesOf();
    const { db, workflow, ready } = bridge({ dependencies });
    const lost = vi.fn<() => Promise<unknown>>()
      .mockRejectedValueOnce(temporalGone())
      .mockResolvedValue({});
    workflow.getHandle.mockReturnValue(closing(lost, 'FAILED') as never);
    await db.infrastructure.saveDeployment(deploying);

    const following = ready().follow('wf-1', 'app-deploy', 'd1', 'shop', deploying);
    await vi.advanceTimersByTimeAsync(REOPEN_FIRST_MS * 4);
    expect(lost).toHaveBeenCalledTimes(1);
    expect(dependencies.stateOf('temporal').state).toBe('down');
    dependencies.answered('temporal');
    await following;

    expect(lost).toHaveBeenCalledTimes(2);
    expect(await statusOf(db, 'd1')).toBe('failed');
    dependencies.stop();
  });

  it('reads a finished deploy\'s verdict again once Temporal answers, never taking the app as running unread', async () => {
    const dependencies = statesOf();
    const { db, workflow, ready } = bridge({ dependencies });
    const result = vi.fn<() => Promise<unknown>>()
      .mockResolvedValueOnce({})
      .mockRejectedValueOnce(temporalGone())
      .mockResolvedValue({ workload: 'unhealthy', workloadReason: 'its pod cannot pull its image' });
    workflow.getHandle.mockReturnValue(closing(result, 'COMPLETED') as never);
    await db.infrastructure.saveDeployment(deploying);

    const following = ready().follow('wf-1', 'app-deploy', 'd1', 'shop', deploying);
    await vi.advanceTimersByTimeAsync(REOPEN_FIRST_MS * 4);
    expect(await statusOf(db, 'd1')).toBe('deploying');
    dependencies.answered('temporal');
    await following;

    expect((await db.infrastructure.getDeployments())[0]).toMatchObject({ status: 'unhealthy', healthReason: 'its pod cannot pull its image' });
    dependencies.stop();
  });

  it('keeps following an app whose end could not be written while the database was gone, and writes it once the database answers', async () => {
    const dependencies = statesOf();
    const { db, workflow, ready } = bridge({ dependencies });
    workflow.getHandle.mockReturnValue(closing(async () => ({}), 'COMPLETED') as never);
    await db.infrastructure.saveDeployment(deploying);
    vi.spyOn(db.infrastructure, 'saveDeploymentInfo').mockRejectedValueOnce(mongoGone());

    let settled = false;
    const following = ready().follow('wf-1', 'app-deploy', 'd1', 'shop', deploying).then(() => { settled = true; });
    await vi.advanceTimersByTimeAsync(REOPEN_FIRST_MS * 4);
    expect(settled).toBe(false);
    expect(await statusOf(db, 'd1')).toBe('deploying');
    expect(dependencies.stateOf('mongo').state).toBe('down');

    dependencies.answered('mongo');
    await following;
    expect(await statusOf(db, 'd1')).toBe('running');
    dependencies.stop();
  });

  it('shows an app failed with why when how its work ended cannot be recorded, and a build the same', async () => {
    const { db, workflow, ready } = bridge();
    workflow.getHandle.mockReturnValue(closing(async () => ({}), 'COMPLETED') as never);
    await db.infrastructure.saveDeployment(deploying);
    await ready().follow('wf-1', 'app-deploy', 'd1', 'shop');
    const app = (await db.infrastructure.getDeployments()).find((dep) => dep.id === 'd1');
    expect(app).toMatchObject({ status: 'failed', failure: 'Koala could not record how the deploy of shop ended: app-deploy wf-1 of d1 is followed without its deployment' });

    await db.releases.savePipelineRun({ id: 'r1', projectId: 'p1', commitSha: 'c'.repeat(40), status: 'queued', temporalWorkflowId: 'wf-2', createdAt: '2026-11-01T00:00:00Z' } as never);
    workflow.getHandle.mockReturnValue(closing(async () => { throw new TypeError('the build said nothing'); }, 'COMPLETED') as never);
    vi.spyOn(workflow, 'getHandle').mockImplementation(() => { throw new TypeError('the handle could not be made'); });
    await ready().follow('wf-2', 'pipeline-run', 'r1', 'p1');
    const [run] = await db.releases.getPipelineRuns();
    expect(run).toMatchObject({ status: 'failed', errorMessage: 'Koala could not record how the build ended: the handle could not be made' });
  });

  it('follows an app another process starts deploying as soon as its record names the workflow', async () => {
    const { db, workflow, ready } = bridge();
    workflow.getHandle.mockReturnValue(closing(async () => ({}), 'COMPLETED') as never);
    const instance = ready();
    const { followed } = firstFollowed(instance);
    await instance.followWork();

    await db.infrastructure.saveDeployment({ ...deploying, temporalWorkflowId: '' });
    await db.infrastructure.saveDeploymentInfo({ id: 'd1', temporalWorkflowId: 'wf-1' });
    await (await followed).following;

    expect(workflow.getHandle).toHaveBeenCalledWith('wf-1');
    expect(await statusOf(db, 'd1')).toBe('running');
    await instance.stop();
  });

  it('tells the owner\'s browsers the moment another process\'s record names the work it started, before it ends', async () => {
    const { io, told } = ownerBrowsers();
    const { db, workflow, ready } = bridge({ io });
    workflow.getHandle.mockReturnValue(closing(() => new Promise<never>(() => undefined), 'RUNNING') as never);
    const instance = ready();
    await instance.followWork();

    await db.infrastructure.saveDeployment({ ...deploying, status: 'destroying', temporalWorkflowId: '' });
    expect(told.emit).not.toHaveBeenCalled();
    await db.infrastructure.saveDeploymentInfo({ id: 'd1', temporalWorkflowId: 'wf-1' });

    expect(io.to).toHaveBeenCalledWith('user:u1');
    expect(told.emit).toHaveBeenCalledWith('deployment-updated');
    expect(await statusOf(db, 'd1')).toBe('destroying');
    await instance.stop();
  });

  it('follows what was already going when it starts, and nothing that names no workflow or has ended', async () => {
    const { db, workflow, ready } = bridge();
    workflow.getHandle.mockReturnValue(closing(async () => ({}), 'COMPLETED') as never);
    await db.infrastructure.saveDeployment(deploying);
    await db.infrastructure.saveDeployment({ ...deploying, id: 'd2', name: 'blog', temporalWorkflowId: '' });
    await db.infrastructure.saveDeployment({ ...deploying, id: 'd3', name: 'wiki', status: 'running', temporalWorkflowId: 'wf-3' });
    const instance = ready();
    const { followed, spy } = firstFollowed(instance);

    await instance.followWork();
    await (await followed).following;

    expect(spy.mock.calls.map((call) => call[0])).toEqual(['wf-1']);
    expect(await statusOf(db, 'd1')).toBe('running');
    expect(await statusOf(db, 'd2')).toBe('deploying');
    await instance.stop();
  });
});

describe('checking each app on its cluster', () => {
  const machine: ClusterMetadata = { id: 'machine-desk', name: 'machine-desk', machineId: 'desk', status: 'healthy', ownerId: 'u1' };
  const running = (over: Partial<DeploymentMetadata> & Pick<DeploymentMetadata, 'id' | 'name'>): DeploymentMetadata =>
    ({ clusterId: 'machine-desk', strategy: 'helm', appType: 'wordpress', ownerId: 'u1', status: 'running', createdAt: 'then', ...over }) as DeploymentMetadata;
  const listOf = (items: unknown[]): string => JSON.stringify({ items });
  const readyPod = { metadata: { name: 'web' }, status: { phase: 'Running', containerStatuses: [{ name: 'web', ready: true, restartCount: 0, state: { running: {} } }] } };

  function checking(namespaces: Array<string | Record<string, unknown>>) {
    const access = mock<ClusterAccess>();
    const reach = { clusterId: 'machine-desk', kind: 'machine' as const, kubeconfig: 'k' };
    access.reach.mockResolvedValue(reach);
    access.kubectl.mockImplementation(async (_reach, args) => (args[1] === 'namespaces' ? listOf(namespaces.map((name) => (typeof name === 'string' ? { metadata: { name } } : name))) : listOf([readyPod])));
    const clusterService = mock<ClusterService>();
    Object.assign(clusterService, { access });
    const { io, told } = ownerBrowsers();
    const made = bridge({ clusterService, io });
    return { ...made, access, io, told };
  }

  it('marks an app whose namespace is not on its cluster unhealthy with why, keeping its record, and reads the namespaces once a cluster', async () => {
    const { db, instance, access, io, told } = checking(['shop-1a2b3c']);
    await db.infrastructure.saveCluster(machine);
    await db.infrastructure.saveDeploymentInfo(running({ id: 'shop', name: 'Shop', namespace: 'shop-1a2b3c' }));
    await db.infrastructure.saveDeploymentInfo(running({ id: 'gone', name: 'Gone', namespace: 'gone-4d5e6f' }));
    await instance.checkApps();
    const byId = Object.fromEntries((await db.infrastructure.getDeployments()).map((dep) => [dep.id, [dep.status, dep.healthReason]]));
    expect(byId).toEqual({ shop: ['running', undefined], gone: ['unhealthy', 'its namespace gone-4d5e6f is not on its cluster, so nothing of it runs there; destroy the app or deploy it again'] });
    expect(access.kubectl.mock.calls.filter(([, args]) => args[1] === 'namespaces')).toHaveLength(1);
    expect(io.to).toHaveBeenCalledWith('user:u1');
    expect(told.emit).toHaveBeenCalledWith('deployment-updated');
  });

  it('keeps an app running while a part it runs without waits for a GPU, says why once, and clears it when the part runs', async () => {
    const { db, instance, access, told } = checking([]);
    const part = (status: object) => ({ kind: 'Pod', metadata: { name: 'recognition-a', labels: { 'koala.app/runs-without': 'photo-recognition' } }, status });
    let recognition = part({ phase: 'Pending', conditions: [{ type: 'PodScheduled', status: 'False', message: '0/1 nodes are available: 1 Insufficient nvidia.com/gpu.' }] });
    access.kubectl.mockImplementation(async (_reach, args) => (args[1] === 'namespaces' ? listOf([{ metadata: { name: 'photos-1a2b3c' } }]) : listOf([readyPod, recognition])));
    await db.infrastructure.saveDeploymentInfo(running({ id: 'photos', name: 'Photos', appType: 'immich', namespace: 'photos-1a2b3c' }));
    await instance.checkApps();
    await instance.checkApps();
    expect((await db.infrastructure.getDeployments())[0]).toMatchObject({ status: 'running', healthReason: 'photo recognition is not running: recognition-a waits for room: 0/1 nodes are available: 1 Insufficient nvidia.com/gpu.' });
    expect(told.emit).toHaveBeenCalledTimes(1);
    recognition = part(readyPod.status);
    await instance.checkApps();
    expect((await db.infrastructure.getDeployments())[0]?.healthReason ?? '').toBe('');
    expect(told.emit).toHaveBeenCalledTimes(2);
  });

  it('says nothing again for an app already marked missing, and judges it by its pods once its namespace is back', async () => {
    const missing = checking([]);
    await missing.db.infrastructure.saveDeploymentInfo(running({ id: 'gone', name: 'Gone', namespace: 'gone-4d5e6f', status: 'unhealthy', healthReason: 'its namespace gone-4d5e6f is not on its cluster, so nothing of it runs there; destroy the app or deploy it again' }));
    await missing.instance.checkApps();
    expect(missing.io.to).not.toHaveBeenCalled();
    const back = checking(['gone-4d5e6f']);
    await back.db.infrastructure.saveDeploymentInfo(running({ id: 'gone', name: 'Gone', namespace: 'gone-4d5e6f', status: 'unhealthy', healthReason: 'its namespace gone-4d5e6f is not on its cluster' }));
    await back.instance.checkApps();
    expect((await back.db.infrastructure.getDeployments())[0]?.status).toBe('running');
  });

  it('says on an app being removed what Kubernetes waits on to delete its namespace, and clears it once that is gone', async () => {
    const held = { metadata: { name: 'shop-1a2b3c' }, status: { phase: 'Terminating', conditions: [{ type: 'NamespaceFinalizersRemaining', status: 'True', message: 'Some content in the namespace has finalizers remaining: example.com/hold in 1 resource instances' }] } };
    const holding = checking([held]);
    await holding.db.infrastructure.saveDeploymentInfo(running({ id: 'shop', name: 'Shop', namespace: 'shop-1a2b3c', status: 'destroying' }));
    await holding.instance.checkApps();
    expect((await holding.db.infrastructure.getDeployments())[0]).toMatchObject({ status: 'destroying', healthReason: 'it is being removed, and Kubernetes is waiting on: Some content in the namespace has finalizers remaining: example.com/hold in 1 resource instances' });
    const gone = checking([]);
    await gone.db.infrastructure.saveDeploymentInfo(running({ id: 'shop', name: 'Shop', namespace: 'shop-1a2b3c', status: 'destroying', healthReason: 'it is being removed, and Kubernetes is waiting on: x' }));
    await gone.instance.checkApps();
    expect((await gone.db.infrastructure.getDeployments())[0]).toMatchObject({ status: 'destroying' });
    expect((await gone.db.infrastructure.getDeployments())[0]).not.toHaveProperty('healthReason');
  });

  it('never lets a registry failure change a status: an MCP server whose probe fails leaves every app as its pods alone would', async () => {
    const world = async (probe: () => Promise<{ tools: number }>) => {
      const made = checking(['tools-1a2b3c', 'blog-4d5e6f']);
      await made.db.infrastructure.saveCluster(machine);
      await made.db.infrastructure.saveDeploymentInfo(running({ id: 'tools', name: 'Tools', appType: 'gitapp', namespace: 'tools-1a2b3c' }));
      await made.db.infrastructure.saveDeploymentInfo(running({ id: 'blog', name: 'Blog', namespace: 'blog-4d5e6f', status: 'unhealthy', healthReason: 'its pod was not ready' }));
      vi.spyOn(made.instance as unknown as { mcpProbes: () => Promise<{ tools: number }> }, 'mcpProbes').mockImplementation(probe);
      await made.instance.checkApps();
      return Object.fromEntries((await made.db.infrastructure.getDeployments()).map((dep) => [dep.id, [dep.status, dep.healthReason ?? '']]));
    };

    const failed = await world(async () => { throw new Error('the MCP registry did not answer'); });
    const silent = await world(async () => ({ tools: 3 }));

    expect(failed).toEqual(silent);
    expect(failed).toEqual({ tools: ['running', ''], blog: ['running', ''] });
  });

  it('checks every app again each half minute once it follows the work, so an app whose namespace went since is shown unhealthy', async () => {
    const namespaces = ['shop-1a2b3c'];
    const { db, instance, access, told } = checking(namespaces);
    await db.infrastructure.saveCluster(machine);
    await db.infrastructure.saveDeploymentInfo(running({ id: 'shop', name: 'Shop', namespace: 'shop-1a2b3c' }));
    const podsRead = new Promise<void>((done) => {
      const list = access.kubectl.getMockImplementation()!;
      access.kubectl.mockImplementation(async (reach, args, input) => {
        const said = await list(reach, args, input);
        if (args[1] === 'pods') done();
        return said;
      });
    });
    const toldChanged = new Promise<void>((done) => { told.emit.mockImplementation(() => { done(); return true; }); });
    await instance.startActiveWorkflowRecovery();
    await podsRead;
    expect((await db.infrastructure.getDeployments())[0]?.status).toBe('running');

    namespaces.splice(0);
    const passes = vi.spyOn(db.infrastructure, 'getDeployments');
    await vi.advanceTimersByTimeAsync(30_000);
    expect(passes, 'no second pass started once the half minute passed').toHaveBeenCalledTimes(1);
    await toldChanged;
    expect((await db.infrastructure.getDeployments())[0]).toMatchObject({ status: 'unhealthy', healthReason: 'its namespace shop-1a2b3c is not on its cluster, so nothing of it runs there; destroy the app or deploy it again' });
    await instance.stop();
  });

  it('never makes again an app deleted while the pass read its cluster', async () => {
    const { db, instance, access } = checking([]);
    await db.infrastructure.saveDeploymentInfo(running({ id: 'gone', name: 'Gone', namespace: 'gone-4d5e6f' }));
    const list = access.kubectl.getMockImplementation()!;
    access.kubectl.mockImplementation(async (reach, args, input) => {
      await db.infrastructure.deleteDeployment('gone');
      return list(reach, args, input);
    });
    await instance.checkApps();
    expect(await db.infrastructure.getDeployments()).toEqual([]);
  });
});

describe('the work the bridge starts on an app\'s cluster is handed how to reach it', () => {
  const DESK = { clusterId: 'machine-desk', kind: 'machine' as const, kubeconfig: 'apiVersion: v1' };
  const app = { id: 'shop', name: 'shop', namespace: 'shop-1a2b3c', clusterId: 'machine-desk', strategy: 'native', appType: 'wordpress', ownerId: 'u1', status: 'running', deploymentId: 'shop1a2b' } as DeploymentMetadata;

  function starting(io?: SocketServer) {
    const access = mock<ClusterAccess>();
    access.reach.mockResolvedValue(DESK);
    access.handOver.mockResolvedValue({ clusterId: 'machine-desk', machine: { deviceId: 'desk' } });
    const clusterService = mock<ClusterService>();
    Object.assign(clusterService, { access });
    clusterService.isKoalasCluster.calledWith('machine-desk').mockReturnValue(true);
    clusterService.ownCluster.mockResolvedValue({ id: 'machine-desk', name: 'desk', machineId: 'desk', status: 'healthy', ownerId: 'u1' } as never);
    const made = bridge({ clusterService, ...(io ? { io } : {}) });
    made.workflow.start.mockResolvedValue(mock<Awaited<ReturnType<WorkflowClient['start']>>>());
    return { ...made, access };
  }

  it('hands a removal the machine to start, with the app that leaves it', async () => {
    const { db, ready, workflow, access } = starting();
    await db.infrastructure.saveDeploymentInfo(app);
    await ready().destroyApp('shop');
    expect(access.handOver).toHaveBeenCalledWith('machine-desk');
    expect(startedWith(workflow)?.args[0]).toMatchObject({ clusterId: 'machine-desk', machine: { deviceId: 'desk', leaving: 'shop' } });
    expect(startedWith(workflow)?.args[0]).not.toHaveProperty('kubeconfigPath');
  });

  it('removes a model-server app\'s cached model on destroy completion only when removeModel was requested, telling the owner what happened', async () => {
    const emitted: Array<{ room: string; event: string; payload: unknown }> = [];
    const io = {
      to: (room: string) => ({ emit: (event: string, payload: unknown) => { emitted.push({ room, event, payload }); return true; } }),
      emit: () => true,
    } as never;
    const { db, ready, workflow } = starting(io);
    const bridge = ready();
    const removedApps: string[] = [];
    bridge.onRemoveAppModel = vi.fn(async (dep: DeploymentMetadata) => {
      removedApps.push(dep.id);
      return dep.id === 'qwen-err'
        ? { removed: false as const, error: 'Desk is not connected' }
        : { removed: true as const };
    });

    let finish: (() => void) | undefined;
    workflow.getHandle.mockImplementation((() => ({
      result: () => new Promise<void>((resolve) => { finish = resolve; }),
      describe: vi.fn(async () => ({ status: { name: 'COMPLETED' } })),
    })) as never);

    const modelApp = { ...app, id: 'qwen-rm', name: 'qwen-rm', ownerId: 'u1', appType: 'vllm', vllmModel: 'acme/tiny' };
    await db.infrastructure.saveDeploymentInfo(modelApp);
    await bridge.destroyApp('qwen-rm', { removeModel: true });
    expect((await db.infrastructure.getDeployments())[0]?.followedFor).toMatchObject({ action: 'app-destroy', removeModel: true });

    await bridge.startActiveWorkflowRecovery();
    finish?.();
    await vi.waitFor(() => expect(removedApps).toEqual(['qwen-rm']));
    await vi.waitFor(() => expect(emitted.some((e) => e.event === 'resource-destroyed' && (e.payload as { id?: string }).id === 'qwen-rm')).toBe(true));
    expect(emitted.find((e) => e.event === 'resource-destroyed')?.payload).toMatchObject({ id: 'qwen-rm', modelRemoved: true });

    const errApp = { ...app, id: 'qwen-err', name: 'qwen-err', ownerId: 'u1', appType: 'vllm', vllmModel: 'acme/tiny' };
    await db.infrastructure.saveDeploymentInfo(errApp);
    await bridge.destroyApp('qwen-err', { removeModel: true });
    await bridge.startActiveWorkflowRecovery();
    finish?.();
    await vi.waitFor(() => expect(emitted.some((e) => e.event === 'resource-destroyed' && (e.payload as { id?: string }).id === 'qwen-err')).toBe(true));
    expect(emitted.find((e) => e.event === 'resource-destroyed' && (e.payload as { id?: string }).id === 'qwen-err')?.payload).toMatchObject({
      id: 'qwen-err',
      modelError: 'Desk is not connected',
    });
  });

  it('destroys an app still deploying by cancelling its deploy, waiting for it to end, then destroying it as any app is', async () => {
    const { db, ready, workflow } = starting();
    const order: string[] = [];
    const deploy = {
      cancel: vi.fn(async () => { order.push('cancel'); }),
      result: vi.fn(async () => { throw Object.assign(new Error('Workflow execution cancelled'), { name: 'WorkflowFailedError' }); }),
      describe: vi.fn(async () => ({ status: { name: order.includes('cancel') ? 'CANCELLED' : 'RUNNING' } })),
    };
    workflow.getHandle.mockImplementation(((id: string) => (id === 'wf-deploy' ? deploy : mock())) as never);
    workflow.start.mockImplementation((async () => { order.push(`start, the app ${(await db.infrastructure.getDeployments())[0]?.status}`); return mock(); }) as never);
    await db.infrastructure.saveDeploymentInfo({ ...app, status: 'deploying', temporalWorkflowId: 'wf-deploy' });
    await ready().destroyApp('shop');
    expect(order).toEqual(['cancel', 'start, the app failed']);
    expect(startedWith(workflow)?.args[0]).toMatchObject({ deploymentId: 'shop1a2b', clusterName: 'desk' });
    expect((await db.infrastructure.getDeployments())[0]?.status).toBe('destroying');
  });

  it('keeps an app as it was when its destroy waits on Temporal, and says why', async () => {
    const { db, ready, workflow } = starting();
    workflow.start.mockRejectedValue(Object.assign(new Error('connect ECONNREFUSED 127.0.0.1:7233'), { code: 'ECONNREFUSED' }));
    await db.infrastructure.saveDeploymentInfo(app);
    expect(await ready().destroyApp('shop')).toMatchObject({ waiting: { dependency: 'temporal', reason: 'it refused the connection (ECONNREFUSED)' } });
    expect((await db.infrastructure.getDeployments())[0]).toMatchObject({ status: 'running', asked: { action: 'app-destroy', waiting: { reason: 'it refused the connection (ECONNREFUSED)' } } });
  });

  it('keeps an app as it was when its destroy is refused for good, with the removal shown refused and why', async () => {
    const { db, ready, workflow } = starting();
    workflow.start.mockRejectedValue(new Error('Temporal is not answering'));
    await db.infrastructure.saveDeploymentInfo(app);
    await expect(ready().destroyApp('shop')).rejects.toThrow('the removal could not be started: Temporal is not answering');
    expect((await db.infrastructure.getDeployments())[0]).toMatchObject({ status: 'running', asked: { action: 'app-destroy', refused: { why: 'the removal could not be started: Temporal is not answering' } } });
  });

  it('asks again for a removal Temporal refused, and starts it this time', async () => {
    const { db, ready, workflow } = starting();
    workflow.start.mockRejectedValueOnce(new Error('Temporal is not answering'));
    await db.infrastructure.saveDeploymentInfo(app);
    await expect(ready().destroyApp('shop')).rejects.toThrow('Temporal is not answering');
    expect(await ready().askAgain('shop')).toMatchObject({ event: 'app-destroy', id: matching(/.+/) });
    expect(startedWith(workflow)?.args[0]).toMatchObject({ deploymentId: 'shop1a2b', machine: { deviceId: 'desk', leaving: 'shop' } });
    expect((await db.infrastructure.getDeployments())[0]).toMatchObject({ status: 'destroying' });
  });

  it('refuses to ask again for an app nothing was refused for, naming it, and starts nothing', async () => {
    const { db, ready, workflow } = starting();
    await db.infrastructure.saveDeploymentInfo(app);
    await expect(ready().askAgain('shop')).rejects.toMatchObject({ status: 409, message: 'shop has nothing refused to ask again' });
    await expect(ready().askAgain('gone')).rejects.toMatchObject({ status: 409, message: 'the app has nothing refused to ask again' });
    expect(workflow.start).not.toHaveBeenCalled();
  });

  it('withdraws a removal that waits on Temporal, leaving the app as it was, and says when nothing was asked', async () => {
    const { db, ready, workflow } = starting();
    workflow.start.mockRejectedValue(Object.assign(new Error('connect ECONNREFUSED 127.0.0.1:7233'), { code: 'ECONNREFUSED' }));
    await db.infrastructure.saveDeploymentInfo(app);
    const cancel = vi.fn(async () => undefined);
    workflow.getHandle.mockReturnValue({ cancel } as never);
    await ready().destroyApp('shop');
    expect(await ready().withdrawAsk('shop')).toBe('withdrawn');
    expect(cancel).toHaveBeenCalled();
    const [kept] = await db.infrastructure.getDeployments();
    expect(kept).toMatchObject({ status: 'running' });
    expect(kept).not.toHaveProperty('asked');
    expect(await ready().withdrawAsk('gone')).toBe('nothing-asked');
  });

  it('deploys an app on a machine by handing its workflow the machine to start, as its owner', async () => {
    const { ready, workflow, access, db } = starting();
    const deal = await ready().deployApp({ name: 'blog', clusterId: 'machine-desk', appType: 'wordpress' }, 'u1');
    expect(deal).toMatchObject({ event: 'app-deploy', id: matching(/.+/), resourceId: matching(/.+/) });
    expect(access.handOver).toHaveBeenCalledWith('machine-desk');
    expect(startedWith(workflow)).toMatchObject({ workflowId: deal.id, args: [{ clusterId: 'machine-desk', machine: { deviceId: 'desk' } }], typedSearchAttributes: startedFor('u1').typedSearchAttributes });
    expect((await db.infrastructure.getDeployments()).find((one) => one.id === deal.resourceId)).toMatchObject({ name: 'blog', ownerId: 'u1', temporalWorkflowId: deal.id });
  });

  it('plans a deploy only for a request the same check lets through', async () => {
    const { ready } = starting();
    await expect(ready().planDeploy({ name: 'shop', clusterId: 'machine-desk', appType: 'odoo-project' }, 'u1')).rejects.toMatchObject({ status: 400, message: 'a odoo-project app is made by Koala from its project, never deployed by hand' });
    await expect(ready().planDeploy({ name: 'llm', clusterId: 'machine-desk', appType: 'vllm', vllmCachePvc: '/etc' }, 'u1')).rejects.toMatchObject({ status: 400, message: matching(/folder name/) });
  });

  it('holds every deploy, the wizard\'s and Koala\'s agent\'s alike, to one request: never a project\'s app, a host folder for a cache, or a namespace or id of its own', async () => {
    const { ready, workflow, db } = starting();
    await expect(ready().deployApp({ name: 'shop', clusterId: 'machine-desk', appType: 'odoo-project' }, 'u1')).rejects.toMatchObject({ status: 400, message: 'a odoo-project app is made by Koala from its project, never deployed by hand' });
    await expect(ready().deployApp({ name: 'llm', clusterId: 'machine-desk', appType: 'vllm', vllmCachePvc: '/etc' }, 'u1')).rejects.toMatchObject({ status: 400, message: matching(/folder name/) });
    expect(workflow.start).not.toHaveBeenCalled();
    const deal = await ready().deployApp({ name: 'erp', clusterId: 'machine-desk', appType: 'odoo', namespace: 'gitea', id: 'someone-elses' }, 'u1');
    const made = (await db.infrastructure.getDeployments()).find((one) => one.id === deal.resourceId);
    expect(deal.resourceId).not.toBe('someone-elses');
    expect(made?.namespace).not.toBe('gitea');
  });

  it('hands a disk resize and a settings sync the machine to start, as a deploy and a removal are, so a machine stopped until something runs on it is started for them', async () => {
    const { db, ready, workflow, access } = starting();
    await db.infrastructure.saveDeploymentInfo(app);
    await ready().resizeDisk('shop', { data: '20Gi' });
    expect(startedWith(workflow)?.args[0]).toMatchObject({ clusterId: 'machine-desk', machine: { deviceId: 'desk' } });
    await db.infrastructure.saveDeploymentInfo({ id: 'shop', status: 'running' });
    await ready().syncConfig('shop');
    expect(startedWith(workflow)?.args[0]).toMatchObject({ clusterId: 'machine-desk', machine: { deviceId: 'desk' } });
    expect(access.handOver.mock.calls).toEqual([['machine-desk'], ['machine-desk']]);
    expect(access.reach).not.toHaveBeenCalled();
  });

  it('starts the removal, resize and settings sync of a project\'s app as work for that project, and of any other app for no project', async () => {
    const { db, ready, workflow } = starting();
    const seen: unknown[] = [];
    workflow.start.mockImplementation((async () => { seen.push(workFor()); return mock(); }) as never);
    workflow.getHandle.mockReturnValue({
      cancel: vi.fn(async () => undefined),
      result: vi.fn(async () => { throw Object.assign(new Error('Workflow execution cancelled'), { name: 'WorkflowFailedError' }); }),
      describe: vi.fn(async () => ({ status: { name: 'CANCELLED' } })),
    } as never);
    await db.infrastructure.saveDeploymentInfo({ ...app, gitappProjectId: 'p1' });
    await ready().resizeDisk('shop', { data: '20Gi' });
    await db.infrastructure.saveDeploymentInfo({ id: 'shop', status: 'running' });
    await ready().syncConfig('shop');
    await ready().destroyApp('shop');
    await db.infrastructure.saveDeploymentInfo({ ...app, id: 'blog', name: 'blog' });
    await ready().destroyApp('blog');
    expect(seen).toEqual([{ project: 'p1' }, { project: 'p1' }, { project: 'p1' }, undefined]);
  });

  it('hands them the reach when the cluster needs no starting', async () => {
    const { db, ready, workflow, access } = starting();
    access.handOver.mockResolvedValue({ clusterId: 'machine-desk', reach: DESK });
    await db.infrastructure.saveDeploymentInfo(app);
    await ready().syncConfig('shop');
    expect(startedWith(workflow)?.args[0]).toMatchObject({ clusterId: 'machine-desk', reach: DESK });
    expect(startedWith(workflow)?.args[0]).not.toHaveProperty('machine');
  });

  it('asks for an app\'s sign-in alone to be brought up to date, and for all of it when its settings change', async () => {
    const { db, ready, workflow } = starting();
    await db.infrastructure.saveDeploymentInfo(app);
    await ready().syncSignIn('shop');
    expect(startedWith(workflow)?.args[0]).toMatchObject({ deploymentRecordId: 'shop', signInOnly: true });
    await db.infrastructure.saveDeploymentInfo({ id: 'shop', status: 'running' });
    await ready().syncConfig('shop');
    expect(startedWith(workflow)?.args[0]).not.toHaveProperty('signInOnly');
  });

  it('starts nothing and changes no record when the app\'s cluster cannot be reached', async () => {
    const { db, ready, workflow, access } = starting();
    await db.infrastructure.saveDeploymentInfo(app);
    access.handOver.mockRejectedValue(Object.assign(new Error('desk is no machine of this account'), { name: 'ClusterUnreachable' }));
    await expect(ready().resizeDisk('shop', { data: '20Gi' })).rejects.toThrow('no machine of this account');
    expect(workflow.start).not.toHaveBeenCalled();
    expect((await db.infrastructure.getDeployments())[0]).toMatchObject({ status: 'running' });
  });
});

describe('consolidating everyone\'s memories', () => {
  const lesson = (id: string, ownerId: string, days: number) => ({
    id, ownerId, category: 'environment_facts' as const, scope: 'global' as const, status: 'active' as const, title: 'DNS lives at Cloudflare', text: 'The person manages DNS at Cloudflare.',
    createdAt: new Date(Date.now() - days * 86_400_000).toISOString(), updatedAt: new Date(Date.now() - days * 86_400_000).toISOString(),
  });

  const INDEX = 'http://index.bridge.test';
  const server = interceptHttp();

  it('retires each person\'s own duplicates, never one person\'s for another\'s, through the memory index, and keeps what the pass found', async () => {
    const asked: string[] = [];
    server.use(http.all(`${INDEX}/*`, ({ request }) => { asked.push(new URL(request.url).pathname); return HttpResponse.json({ result: [] }); }));
    const { db, instance } = bridge({ memoryIndex: unreportedReach({ index: { base: INDEX }, vectors: { base: INDEX, apiKey: 'k' }, embeddings: { base: INDEX } }) });
    for (const item of [lesson('a1', 'u1', 8), lesson('a2', 'u1', 6), lesson('b1', 'u2', 7)]) await db.memory.saveMemory(item);

    await instance.consolidateMemoryBank();

    expect((await db.memory.getMemories()).map((item) => [item.id, item.mergedInto ?? 'current']).sort()).toEqual([['a1', 'a2'], ['a2', 'current'], ['b1', 'current']]);
    expect(instance.lastConsolidation).toMatchObject({ live: 1 });
    expect(asked).toContain('/api/v1/koala-memory/delete-tasks');
  });

  it('keeps every person\'s memories, saying why, where no memory index was given', async () => {
    const { db, instance } = bridge({ memoryIndex: { off: 'root keeps no memories, so it has no memory index; each instance does' } });
    for (const item of [lesson('c1', 'u3', 8), lesson('c2', 'u3', 6)]) await db.memory.saveMemory(item);

    await instance.consolidateMemoryBank();

    expect((await db.memory.getMemories()).every((item) => !item.mergedInto)).toBe(true);
    expect(await db.memory.getKeepingState('u3')).toMatchObject({ state: 'down', reason: 'memories cannot be kept here: root keeps no memories, so it has no memory index; each instance does' });
  });
});
