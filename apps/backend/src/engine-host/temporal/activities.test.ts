import { anyOf, matching, objectWith } from '../../platform/lib/test-matchers.js';
import { describe, it, expect, vi } from 'vitest';
import { MockActivityEnvironment } from '@temporalio/testing';
import { attemptOver } from '@koala/engine-core';
import { http, HttpResponse, interceptHttp } from '@koala/engine-core/testing/http';
import { HANDOVER_TOOL } from '../../engine/lib/run-grants.js';
import { stepImplementation } from '@koala/agent-engine/procedure';
import { CANCEL_POLL_MS, createEngineActivities, createNodeRunner, createStreamActivities, NODE_HEARTBEAT_MS, type EngineServices } from './activities.js';
import type { Task } from '../tools/tasks.js';
import { createEventBus, type EngineEvent } from '@koala/agent-engine';
import { createAgentRegistry } from '../registries/registry.js';
import type { RunTicket, ToolCallArgs, ToolCallOutcome } from './contracts.js';
import { copiesIn, grantHeld, grantsHeldInMemory } from '../../engine/testing/run-grants.js';
import { memoryDatabase } from '../../platform/testing/memory-database.js';
import { asPerson } from '../../platform/lib/permissions.js';

const runsUntilStopped = (saw: (signal: AbortSignal) => void) => vi.fn(async (_args: unknown, _attempt: unknown, signal?: AbortSignal) => {
  saw(signal!);
  await new Promise<void>((resolve) => signal!.addEventListener('abort', () => resolve(), { once: true }));
  return { ok: false, digest: 'stopped' };
}) as never;

async function handedBackWhenItsWorkerGoes(env: MockActivityEnvironment, running: Promise<unknown>, seen: () => AbortSignal | undefined, reason: 'WORKER_SHUTDOWN' | 'TIMED_OUT' | 'NOT_FOUND' = 'WORKER_SHUTDOWN'): Promise<void> {
  await vi.waitUntil(() => seen() !== undefined);
  env.cancel(reason);
  await expect(running).rejects.toMatchObject({ type: 'WorkerGoingAway', nonRetryable: false });
  expect(seen()?.aborted).toBe(true);
  expect(attemptOver(seen()?.reason)).toBe(true);
}

const NODE_CALL = {
  node: { id: 'call', kind: 'call-model', settings: {}, position: { x: 0, y: 0 } },
  origin: 'call',
  inputs: {},
  execution: 1,
  run: {
    identity: { runId: 'run-1', depth: 0, agentId: 'koala', loopId: 'x', loopVersion: '1', trigger: 'user' },
    launch: { ownerId: 'user-1', grantId: 'grant-1' },
    inputs: {},
    counters: { rounds: 0, promptTokens: 0, completionTokens: 0, totalTokens: 0, toolCalls: 0, childRuns: 0, startedAt: 0, elapsedMs: 0 },
    budget: {},
    cleaningUp: false,
  },
} as never;

const ticket = (over: Partial<RunTicket> = {}): RunTicket => ({
  runId: 'run-1',
  depth: 0,
  ownerId: 'user-1',
  grantId: 'grant-1',
  agentSlug: 'koala',
  trigger: 'user',
  ...over,
});

function services(over: Partial<EngineServices> = {}): { services: EngineServices; events: EngineEvent[] } {
  const bus = createEventBus();
  const events: EngineEvent[] = [];
  bus.subscribe((event) => events.push(event));

  return {
    events,
    services: {
      registry: createAgentRegistry(),
      endpoints: {
        forAgent: vi.fn(async () => ({
          endpoint: {
            baseUrl: 'https://models.test/v1',
            apiKey: 'k',
            model: 'test-model',
            rateLimitKey: `bucket-${Math.random()}`,
            ownerId: 'user-1',
            label: 'Test',
          },
          maxTokens: 500,
        })),
      },
      environments: {
        describe: vi.fn(async () => sandboxEnvironment()),
        describeShared: vi.fn(async () => sandboxEnvironment()),
        composeShared: vi.fn(async () => { throw new Error('composing is not used here'); }),
        forRun: vi.fn(async () => undefined),
        release: vi.fn(async () => undefined),
      },
      tools: { run: vi.fn(async () => ({ ok: true, digest: 'tool digest', content: 'tool content' })), check: vi.fn(async () => undefined), shown: vi.fn(async (_args: ToolCallArgs, outcome: ToolCallOutcome) => outcome) },
      merges: { run: vi.fn(async () => ({ merged: 2 })) },
      grants: grantsHeldInMemory(),
      copies: copiesIn(memoryDatabase().engine),
      bus,
      ...over,
    },
  };
}

const sandboxEnvironment = () => ({
  kind: 'sandbox' as const,
  id: 'engine-run-1',
  capabilities: { kind: 'sandbox' as const, lifecycle: 'invocation' as const },
  workspace: {
    runId: 'run-1',
    ownerId: 'user-1',
    agent: 'koala',
    image: 'registry.access.redhat.com/ubi9/nodejs-22',
    provides: ['bash', 'git', 'node', 'npm'],
    egressMode: 'declared' as const,
    lifetimeMs: 30 * 60_000,
    cpu: '2',
    memory: '2Gi',
    env: [],
    egress: [],
  },
});

function stoppableTool(): { svc: EngineServices; env: MockActivityEnvironment; seen: () => AbortSignal | undefined } {
  const { services: svc } = services();
  let seen: AbortSignal | undefined;
  svc.tools.run = runsUntilStopped((signal) => { seen = signal; });
  return { svc, env: new MockActivityEnvironment(), seen: () => seen };
}

describe('the remaining engine activities', () => {
  it('delegates tool calls to the tool runtime', async () => {
    const { services: svc } = services();
    const activities = createEngineActivities(svc);

    const outcome = await activities.EngineToolActivity({
      ticket: ticket(),
      nodeId: 'work',
      name: 'read_file',
      arguments: '{"path":"README.md"}',
    });

    expect(outcome).toMatchObject({ ok: true, digest: 'tool digest' });
    expect(svc.tools.run).toHaveBeenCalledWith(objectWith({ name: 'read_file' }), 1, anyOf(AbortSignal));
  });

  it('checks a call for a machine and shows the model its result through the same tool runtime', async () => {
    const { services: svc } = services();
    const refusal = { ok: false, digest: 'This run\'s access was revoked, so it may not use read_file.' };
    svc.tools.check = vi.fn(async () => refusal);
    svc.tools.shown = vi.fn(async () => ({ ok: true, digest: 'the notes' }));
    const activities = createEngineActivities(svc);
    const call = { ticket: ticket(), nodeId: 'work', name: 'read_file', arguments: '{"path":"notes.md"}' };

    expect(await activities.EngineToolCheckActivity(call)).toEqual(refusal);
    expect(await activities.EngineToolShownActivity({ args: call, outcome: { ok: true, digest: 'the notes\u{E0041}' } })).toEqual({ ok: true, digest: 'the notes' });
    expect(svc.tools.shown).toHaveBeenCalledWith(call, { ok: true, digest: 'the notes\u{E0041}' });
  });

  it('keeps a long tool call alive with heartbeats, and hands it the stop when the run is stopped', async () => {
    const { svc, env, seen: seenOf } = stoppableTool();
    const beats: unknown[] = [];
    env.on('heartbeat', (detail: unknown) => beats.push(detail));
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] });
    try {
      const running = env.run(createEngineActivities(svc).EngineToolActivity, { ticket: ticket(), nodeId: 'work', name: 'run_command', arguments: '{"command":"sleep 600"}' });
      vi.advanceTimersByTime(NODE_HEARTBEAT_MS * 3);
      expect(beats.length).toBeGreaterThanOrEqual(3);
      env.cancel();
      expect(await running).toEqual({ ok: false, digest: 'stopped' });
      expect(seenOf()?.aborted).toBe(true);
    } finally {
      vi.useRealTimers();
    }
  });

  it('hands a tool call back to be run again on another worker when its own worker goes away, ending its own work with the attempt and saying the attempt is over, not the run', async () => {
    const { svc, env, seen } = stoppableTool();
    await handedBackWhenItsWorkerGoes(env, env.run(createEngineActivities(svc).EngineToolActivity, { ticket: ticket(), nodeId: 'work', name: 'provision', arguments: '{}' }), seen);
  });

  it('ends a tool call\'s own work when Temporal gave up on its attempt, saying the attempt is over, so what outlives it is left to the attempt run again', async () => {
    const { svc, env, seen } = stoppableTool();
    await handedBackWhenItsWorkerGoes(env, env.run(createEngineActivities(svc).EngineToolActivity, { ticket: ticket(), nodeId: 'work', name: 'provision', arguments: '{}' }), seen, 'TIMED_OUT');
  });

  it('hears that the run was stopped even when nothing cancels the call itself', async () => {
    const { services: svc } = services();
    svc.runCancelled = vi.fn(async () => true);
    svc.tools.run = runsUntilStopped(() => undefined);
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] });
    try {
      const running = createEngineActivities(svc).EngineToolActivity({ ticket: ticket(), nodeId: 'work', name: 'run_command', arguments: '{"command":"sleep 600"}' });
      vi.advanceTimersByTime(CANCEL_POLL_MS);
      expect(await running).toEqual({ ok: false, digest: 'stopped' });
      expect(svc.runCancelled).toHaveBeenCalledWith('run-1');
    } finally {
      vi.useRealTimers();
    }
  });

  it('hands a call started after its run was stopped the stop at once, and still answers with what it returned', async () => {
    const { services: svc } = services();
    let seen: AbortSignal | undefined;
    svc.tools.run = vi.fn(async (_args, _attempt, signal?: AbortSignal) => {
      seen = signal;
      return { ok: true, digest: 'cleaned up' };
    }) as never;
    const outcome = await createEngineActivities(svc).EngineToolActivity({ ticket: ticket(), nodeId: 'work', name: 'run_command', arguments: '{}', hearsStops: true, stoppedBecause: 'the run was cancelled' });
    expect(outcome).toEqual({ ok: true, digest: 'cleaned up' });
    expect(seen?.aborted).toBe(true);
    expect(seen?.reason).toBe('the run was cancelled');
  });

  it('never asks a run that hears its stops through cancellation whether it was stopped', async () => {
    const { services: svc } = services();
    svc.runCancelled = vi.fn(async () => true);
    svc.tools.run = vi.fn(async () => ({ ok: true, digest: 'done' })) as never;
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] });
    try {
      const running = createEngineActivities(svc).EngineToolActivity({ ticket: ticket(), nodeId: 'work', name: 'read_file', arguments: '{}', hearsStops: true });
      vi.advanceTimersByTime(CANCEL_POLL_MS * 3);
      expect(await running).toEqual({ ok: true, digest: 'done' });
      expect(svc.runCancelled).not.toHaveBeenCalled();
    } finally {
      vi.useRealTimers();
    }
  });

  it('delegates a custom merge strategy to its runtime', async () => {
    const { services: svc } = services();
    const activities = createEngineActivities(svc);

    expect(await activities.EngineMergeActivity({
      ticket: ticket(), nodeId: 'join', strategy: 'conflict-resolver', children: [],
    })).toEqual({ merged: 2 });
  });

  it('resolves and releases the run environment through the resolver, keyed by the run', async () => {
    const { services: svc } = services();
    const activities = createEngineActivities(svc);

    expect(await activities.EngineResolveEnvironmentActivity({ ticket: ticket() }))
      .toMatchObject({ kind: 'sandbox', id: 'engine-run-1' });

    await activities.EngineReleaseEnvironmentActivity({ ticket: ticket(), environmentId: 'engine-run-1' });

    expect(svc.environments.release).toHaveBeenCalledWith('run-1');
  });

  it('publishes workflow-side events onto the bus', async () => {
    const { services: svc, events } = services();
    const activities = createEngineActivities(svc);

    await activities.EnginePublishActivity({
      events: [
        { type: 'run.started', runId: 'run-1', at: 'now', agentId: 'koala', loopId: 'interactive-chat' },
        { type: 'notice', runId: 'run-1', at: 'now', level: 'info', message: 'waiting on you' },
      ],
    });

    expect(events.map((e) => e.type)).toEqual(['run.started', 'notice']);
  });

  it('hands a notice meant for people to whoever posts it, with the run\'s owner, and nothing else', async () => {
    const { services: svc } = services();
    const posted: unknown[] = [];
    const activities = createEngineActivities({ ...svc, post: async (ownerId, notice) => { posted.push({ ownerId, notice }); } });

    await activities.EnginePublishActivity({
      ownerId: 'user-1',
      events: [
        { type: 'notice', runId: 'run-1', at: 'now', level: 'info', message: 'ready', post: { key: 'k', kind: 'workspace-ready' } },
        { type: 'notice', runId: 'run-1', at: 'now', level: 'info', message: 'just a note' },
      ] as never,
    });

    expect(posted).toEqual([{ ownerId: 'user-1', notice: { key: 'k', kind: 'workspace-ready' } }]);
  });

  it('tells the run\'s owner when a run asks before a call, naming only the tool', async () => {
    const { services: svc } = services();
    const asked: Array<{ ownerId: string; tool: string }> = [];
    const activities = createEngineActivities({ ...svc, asking: async (ownerId, tool) => { asked.push({ ownerId, tool }); } });

    await activities.EnginePublishActivity({
      ownerId: 'user-1',
      events: [
        { type: 'notice', runId: 'run-1', at: 'now', level: 'warn', nodeId: 'approve', callId: 'c1', tool: 'delete_file', message: 'koala wants to run delete_file on this run: {"path":"secret.txt"}' },
        { type: 'notice', runId: 'run-1', at: 'now', level: 'info', message: 'just a note' },
      ] as never,
    });
    await activities.EnginePublishActivity({
      events: [{ type: 'notice', runId: 'run-2', at: 'now', level: 'warn', callId: 'c2', tool: 'run_command', message: 'no owner' }] as never,
    });

    expect(asked).toEqual([{ ownerId: 'user-1', tool: 'delete_file' }]);
  });

  it('hands where a project\'s deletion stands to whoever tells its owner, and refuses without retrying when nothing here does', async () => {
    const { services: svc } = services();
    const changes: unknown[] = [];
    const change = { ownerId: 'user-1', projectId: 'p1', progress: { seq: 1, phase: 'deleting' as const, work: [], parts: {} } };
    await createStreamActivities({ ...svc, deletionChanged: async (told) => { changes.push(told); } }).ProjectDeletionChangedActivity(change);
    expect(changes).toEqual([change]);
    await expect(createStreamActivities(svc).ProjectDeletionChangedActivity(change)).rejects.toMatchObject({ nonRetryable: true });
  });

  it('passes how the removal of this Koala\'s owner stands on to root, where there is a root to tell, and refuses where there is none', async () => {
    const { services: svc } = services();
    const changes: unknown[] = [];
    const change = { ownerId: 'user-1', progress: { seq: 1, phase: 'deleting' as const, work: [], parts: {} } };
    await createStreamActivities({ ...svc, accountDeletionChanged: async (told) => { changes.push(told); } }).AccountDeletionChangedActivity(change);
    expect(changes).toEqual([change]);
    await expect(createStreamActivities(svc).AccountDeletionChangedActivity(change)).rejects.toMatchObject({ nonRetryable: true });
  });

  it('asks the bench of the person whose idle countdown ran out and answers what it did, and answers that nothing was done where there is no bench', async () => {
    const { services: svc } = services();
    const asked: string[] = [];
    const withBench = createStreamActivities({ ...svc, benchIdle: async (ownerId) => { asked.push(ownerId); return asked.length === 1 ? 'busy' : 'started'; } });

    expect(await withBench.EngineBenchIdleActivity({ ownerId: 'user-1' })).toBe('busy');
    expect(await withBench.EngineBenchIdleActivity({ ownerId: 'user-2' })).toBe('started');
    expect(asked).toEqual(['user-1', 'user-2']);
    expect(await createStreamActivities(svc).EngineBenchIdleActivity({ ownerId: 'user-1' })).toBe('nothing');
  });
});

const nodeHandedBack = async (reason: 'WORKER_SHUTDOWN' | 'NOT_FOUND'): Promise<void> => {
  let seen: AbortSignal | undefined;
  const waits = stepImplementation('call-model', (request) => {
    seen = (request as { run: { signal: AbortSignal } }).run.signal;
    return new Promise((resolve) => seen!.addEventListener('abort', () => resolve({ exit: 'stopped' }), { once: true }));
  });
  const env = new MockActivityEnvironment();
  await handedBackWhenItsWorkerGoes(env, env.run(createNodeRunner([waits], undefined), NODE_CALL), () => seen, reason);
};

describe('running a node as an activity', () => {
  it('hands a node back to be run again on another worker when its own worker goes away, ending its own work with the attempt, as a model stream must not outlive it', async () => {
    await nodeHandedBack('WORKER_SHUTDOWN');
  });

  it('ends a node\'s own work when its run is gone from Temporal, as a turn killed mid-reply must stop streaming', async () => {
    await nodeHandedBack('NOT_FOUND');
  });

  it('keeps telling Temporal it is alive while a node runs, so a worker that dies is noticed in a minute rather than half an hour', async () => {
    vi.useFakeTimers();
    try {
      let finish: () => void = () => undefined;
      const slow = stepImplementation('call-model', () => new Promise((resolve) => { finish = () => resolve({ exit: 'answered' }); }));
      const runner = createNodeRunner([slow], undefined);
      const env = new MockActivityEnvironment();
      const beats: unknown[] = [];
      env.on('heartbeat', (detail: unknown) => beats.push(detail));

      const running = env.run(runner, NODE_CALL);
      await vi.advanceTimersByTimeAsync(NODE_HEARTBEAT_MS * 3 + 1);
      finish();
      await running;
      const afterFinishing = beats.length;
      await vi.advanceTimersByTimeAsync(NODE_HEARTBEAT_MS * 3);

      expect(afterFinishing).toBe(3);
      expect(beats).toHaveLength(3);
    } finally {
      vi.useRealTimers();
    }
  });
});

describe('settling the tasks a run claimed', () => {
  const task = (over: Partial<Task>): Task => ({
    id: 't', ownerId: 'user-1', title: 'Write hello.txt', doneMeans: 'it exists', dependsOn: [], status: 'running',
    runs: ['run-1'], createdAt: 'then', updatedAt: 'then', ...over,
  });

  it('marks a task the run left running as failed, saying how the run ended, and leaves everything else alone', async () => {
    const stored = [
      task({ id: 'left-running' }),
      task({ id: 'recorded', status: 'done' }),
      task({ id: 'someone-elses', runs: ['run-1', 'run-2'] }),
    ];
    const saved: Task[] = [];
    const { services: svc } = services({ tasks: { list: async () => stored, save: async (updated) => { saved.push(updated); } } });

    const settled = await createEngineActivities(svc).EngineSettleClaimsActivity({ ownerId: 'user-1', runId: 'run-1', outcome: 'failed', reason: '"turn" failed: the endpoint is down' });

    expect(settled).toEqual(['left-running']);
    expect(saved).toEqual([objectWith({
      id: 'left-running',
      status: 'failed',
      evidence: 'the run working on it ended without recording an outcome: failed — "turn" failed: the endpoint is down',
    })]);
  });
});


describe('a run handing work to another agent', () => {
  const persona = (slug: string, agents: string[] = []) => ({ slug, name: slug, description: slug, version: '1', prompt: 'p', procedure: 'tool-rounds', guidance: '', returns: '', failures: [], tools: [], environment: {}, agents });

  it('resolves the agent only when the run handing it work holds that hand-off and its grant is live', async () => {
    const grants = grantsHeldInMemory();
    const from = ticket({ agentSlug: 'asker', grantId: await grantHeld(grants) });
    const registry = createAgentRegistry({ agentStore: { list: async () => [persona('asker', ['helper']), persona('helper'), persona('other')] }, toolCatalogue: { list: async () => [] } });
    const activities = createEngineActivities(services({ registry, grants }).services);
    expect(await activities.EngineResolveAgentActivity({ ownerId: 'user-1', agentSlug: 'helper', handedBy: from })).toMatchObject({ found: true });
    expect(await activities.EngineResolveAgentActivity({ ownerId: 'user-1', agentSlug: 'other', handedBy: from }))
      .toEqual({ found: false, refused: 'asker is not allowed to hand work to "other" — grant it the agent first', callableAgents: [] });
  });
});

describe('the run a tree is grown by', () => {
  const tree = { id: 'tree-1', ownerId: 'user-1', name: 'Paper', type: 'research-paper', projectIds: [], createdAt: 'then', updatedAt: 'then' };
  const grants = grantsHeldInMemory();
  const grantFor = async (ownerId: string, runId: string) => (await grants.issueOnce({ ownerId, runId, principal: asPerson(ownerId), startedBy: 'person' })).id;
  const neverStarted = (runId: string) => grants.neverStarted(runId);
  const grove = (types: { id: string; label: string; summary: string; agent?: string; ownerId?: string }[], over: Partial<EngineServices> = { grantFor, neverStarted }) => services({
    ...over,
    grove: {
      trees: { list: async () => [tree] as never },
      branches: { list: async () => [] },
      leaves: { list: async () => [] },
      tasks: { list: async () => [] },
      treeTypes: async () => types,
    },
  }).services;

  it('starts the agent the tree\'s type names, on that agent\'s procedure, keyed to the tree', async () => {
    const copies = copiesIn(memoryDatabase().engine);
    const activities = createEngineActivities(grove([{ id: 'research-paper', label: 'Paper', summary: 's', agent: 'grove-paper' }], { grantFor, neverStarted, copies }));

    const input = await activities.GroveRunInputActivity({ treeId: 'tree-1', ownerId: 'user-1' });
    expect(await copies.procedureOfRun('user-1', input.ticket.runId)).toEqual(input.procedure);

    expect(input.ticket).toMatchObject({ runId: matching(/^grove-run-tree-1~[0-9a-z]+$/), agentSlug: 'grove-paper', ownerId: 'user-1' });
    expect(input.procedure.id).toBe('grove-paper-run');
    expect(input.contentNames).toEqual({ procedure: matching(/^[0-9a-f]{64}$/), agent: matching(/^[0-9a-f]{64}$/) });
    expect(input.inputs).toMatchObject({ treeId: 'tree-1' });
    expect(await grants.grant(input.ticket.grantId)).toMatchObject({ runId: input.ticket.runId, personId: 'user-1', startedBy: 'person', state: 'live' });
  });

  it('starts the same run with the same grant when the start is tried again, and ends that grant when the run never started', async () => {
    const activities = createEngineActivities(grove([{ id: 'research-paper', label: 'Paper', summary: 's' }]));
    const first = await activities.GroveRunInputActivity({ treeId: 'tree-1', ownerId: 'user-1', at: 1_700_000_000_000 });
    const again = await activities.GroveRunInputActivity({ treeId: 'tree-1', ownerId: 'user-1', at: 1_700_000_000_000 });
    expect(again.ticket).toMatchObject({ runId: first.ticket.runId, grantId: first.ticket.grantId });

    await activities.GroveRunNeverStartedActivity({ runId: first.ticket.runId });
    expect(await grants.grant(first.ticket.grantId)).toMatchObject({ state: 'ended' });
  });

  it('refuses, without retrying, to grow a tree where no run grant can be issued', async () => {
    const ungranted = createEngineActivities(grove([{ id: 'research-paper', label: 'Paper', summary: 's' }], {}));
    await expect(ungranted.GroveRunInputActivity({ treeId: 'tree-1', ownerId: 'user-1' })).rejects.toThrow(/issues no run grants, so it cannot grow a tree/);
  });

  it('starts the grove agent when the type names none', async () => {
    const activities = createEngineActivities(grove([{ id: 'research-paper', label: 'Paper', summary: 's' }]));
    expect((await activities.GroveRunInputActivity({ treeId: 'tree-1', ownerId: 'user-1' })).procedure.id).toBe('grove-run');
  });

  it('refuses, without retrying, a tree that is not there or an agent that does not exist', async () => {
    const missing = createEngineActivities(grove([{ id: 'research-paper', label: 'Paper', summary: 's', agent: 'ghost' }]));
    await expect(missing.GroveRunInputActivity({ treeId: 'tree-1', ownerId: 'user-1' })).rejects.toThrow(/no agent called "ghost"/);
    await expect(missing.GroveRunInputActivity({ treeId: 'nope', ownerId: 'user-1' })).rejects.toThrow(/no tree "nope"/);
  });
});

describe('concluding a workspace', () => {
  const saved = { saved: true as const, owner: 'koala-user-1', repo: 'x', commit: 'c0ffee' };

  it('releases a tree\'s workspace, and concludes a conversation\'s for the agent it is held with', async () => {
    const release = vi.fn(async () => saved);
    const conclude = vi.fn(async () => saved);
    const { services: svc } = services({
      treeWorkspaces: { release } as never,
      conversationWorkspaces: { conclude },
      conversationAgent: async (_ownerId, id) => (id === 'c1' ? 'delivery' : undefined),
    });
    const activities = createEngineActivities(svc);

    expect(await activities.ConcludeWorkspaceActivity({ ownerId: 'user-1', workspace: { kind: 'tree', id: 't1' } })).toEqual(saved);
    await activities.ConcludeWorkspaceActivity({ ownerId: 'user-1', workspace: { kind: 'conversation', id: 'c1' } });
    await activities.ConcludeWorkspaceActivity({ ownerId: 'user-1', workspace: { kind: 'conversation', id: 'gone' } });

    expect(release).toHaveBeenCalledWith('t1', 'user-1');
    expect(conclude.mock.calls).toEqual([
      [{ conversationId: 'c1', ownerId: 'user-1', agentSlug: 'delivery' }],
      [{ conversationId: 'gone', ownerId: 'user-1', agentSlug: 'koala' }],
    ]);
  });

  it('fails, so Temporal retries it, when the save does not work', async () => {
    const { services: svc } = services({ treeWorkspaces: { release: async () => { throw new Error('Gitea is down'); } } as never });

    await expect(createEngineActivities(svc).ConcludeWorkspaceActivity({ ownerId: 'user-1', workspace: { kind: 'tree', id: 't1' } })).rejects.toThrow('Gitea is down');
  });
});

describe('publishing a run\'s events', () => {
  it('stamps each with the run\'s owner, so only that person\'s browsers receive it', async () => {
    const { services: svc, events } = services();
    const event = { type: 'tool.called', runId: 'run-1', at: 'now', nodeId: 'tools', callId: 'a', name: 'read_file', args: '{}' } as EngineEvent;

    await createEngineActivities(svc).EnginePublishActivity({ ownerId: 'user-1', events: [event] });

    expect(events).toEqual([{ ...event, ownerId: 'user-1' }]);
  });
});

describe('asking a run whose access was revoked for a handover note', () => {
  const network = interceptHttp();
  const answering = (...deltas: object[]) => {
    const asked: string[] = [];
    network.use(http.post('https://models.test/v1/chat/completions', async ({ request }) => {
      asked.push(await request.text());
      return new HttpResponse([...deltas.map((delta) => `data: ${JSON.stringify({ choices: [{ delta }] })}\n`), 'data: [DONE]\n'].join('\n'), { headers: { 'content-type': 'text/event-stream' } });
    }));
    return asked;
  };
  const leaving = (note: string) => ({ tool_calls: [{ index: 0, id: 'c1', function: { name: HANDOVER_TOOL, arguments: JSON.stringify({ note }) } }] });
  const handover = async (over: Partial<EngineServices> = {}, run: Partial<RunTicket> = {}) => {
    const { services: svc } = services(over);
    const left = await createEngineActivities(svc).EngineHandoverActivity({ ticket: ticket(run), ask: 'Fix the form', because: 'project-removed', steps: [{ name: 'read_file', ok: true, digest: 'form.xml' }] } as never);
    return { left, svc };
  };

  it('keeps the note the model leaves, as the agent the run was, with its own model and copy', async () => {
    const asked = answering(leaving('  The form is half done.  '));
    const run = vi.fn(async () => ({ ok: true, digest: 'kept', content: 'kept', artifacts: [{ kind: 'file' as const, path: '/work/handover.md' }] }));
    const { left, svc } = await handover({ tools: { run, check: vi.fn(async () => undefined), shown: vi.fn() } as never }, { copy: 'c'.repeat(64), modelId: 'models/one' });
    expect(left).toEqual({ note: 'The form is half done.', path: '/work/handover.md' });
    expect(asked[0]).toContain('Fix the form');
    expect(asked[0]).toContain('read_file: form.xml');
    expect(svc.endpoints.forAgent).toHaveBeenCalledWith({ ownerId: 'user-1', agentSlug: 'koala', modelId: 'models/one', copy: 'c'.repeat(64) });
    expect(run).toHaveBeenCalledWith(objectWith({ name: HANDOVER_TOOL, granted: [HANDOVER_TOOL], arguments: JSON.stringify({ note: 'The form is half done.', because: 'project-removed' }) }));
  });

  it('takes what the model wrote as the note when it did not use the tool, and says when it wrote nothing', async () => {
    answering({ content: 'Still to do: the list.' });
    expect((await handover()).left).toEqual({ note: 'Still to do: the list.' });
    answering({ content: '   ' });
    const { left, svc } = await handover();
    expect(left).toEqual({ failed: 'its model answered without a note' });
    expect(svc.tools.run).not.toHaveBeenCalled();
  });

  it('says why there is no note: an agent on a machine, a model that does not answer, a note that could not be kept', async () => {
    expect((await handover({}, { modelId: 'machine:desk:claude' })).left).toEqual({ failed: 'it ran on an agent on a machine, which cannot be asked for a note once its access is gone' });
    expect((await handover({ endpoints: { forAgent: vi.fn(async () => { throw new Error('it has no model'); }) } })).left).toEqual({ failed: 'its model did not answer: it has no model' });
    answering({ content: 'Half done.' });
    expect((await handover({ tools: { run: vi.fn(async () => ({ ok: false, digest: 'refused', content: 'the folder is gone' })) } as never })).left).toEqual({ note: 'Half done.', failed: 'the folder is gone' });
  });
});

describe('sending a workspace\'s work to a machine', () => {
  it('starts the run\'s workspace before it bundles the folder, so a conversation workspace nothing has run in yet still goes', async () => {
    const { createMachineWork } = await import('../sandboxes/machine-work.js');
    let running = false;
    const exec = vi.fn(async () => { running = true; return { exitCode: 0, stdout: '', stderr: '' }; });
    const forRun = vi.fn(async () => ({ exec }) as never);
    const sendBranch = vi.fn(async () => {
      if (!running) throw new Error('the workspace is not running');
      return { commit: 'c0ffee' };
    });
    const machineWork = createMachineWork({
      documents: { sendBranch } as never,
      repoFor: async () => ({ repo: 'conversation-c1', path: '/work', describe: 'this conversation\'s documents' }),
    });
    const base = services();
    const activities = createEngineActivities({ ...base.services, environments: { ...base.services.environments, forRun }, machineWork });
    const environment = { id: 'engine-conversation-c1', spec: { kind: 'sandbox' as const, lifecycle: 'persistent' as const } };

    const sent = await activities.EngineMachineSendActivity({
      ownerId: 'user-1', workspaceRunId: 'conversation-c1', branch: 'machine/d/k', message: 'Work so far',
      start: { ticket: ticket({ runId: 'run-1-research-1' }), environment },
    });

    expect(forRun).toHaveBeenCalledWith({ ticket: ticket({ runId: 'run-1-research-1' }), environment });
    expect(exec).toHaveBeenCalledWith({ command: 'true' });
    expect(sendBranch).toHaveBeenCalledWith(objectWith({ repo: 'conversation-c1', folder: '/work', branch: 'machine/d/k' }));
    expect(sent).toEqual({ repo: 'conversation-c1', folder: '/work', commit: 'c0ffee' });
  });
});

describe('recording a machine\'s cluster as the workflows start and stop it', () => {
  const records = () => ({ started: vi.fn(async () => undefined), stopped: vi.fn(async () => undefined), gone: vi.fn(async () => undefined), idle: vi.fn(async () => true) });
  const streamWith = (machineClusters?: ReturnType<typeof records>) => createStreamActivities({ registry: {} as never, endpoints: {} as never, bus: createEventBus(), machineClusters });

  it('hands each step to the cluster records', async () => {
    const clusters = records();
    const activities = streamWith(clusters);
    const result = { state: 'running' as const, meshIp: '100.64.0.7', kubeconfig: 'k' };
    await activities.EngineMachineClusterStartedActivity({ clusterId: 'machine-desk', result });
    await activities.EngineMachineClusterStoppedActivity({ clusterId: 'machine-desk' });
    expect(await activities.EngineMachineClusterIdleActivity({ clusterId: 'machine-desk', leaving: 'shop' })).toBe(true);
    expect(clusters.started).toHaveBeenCalledWith('machine-desk', result);
    expect(clusters.stopped).toHaveBeenCalledWith('machine-desk');
    expect(clusters.gone).toHaveBeenCalledWith('shop');
    expect(clusters.gone.mock.invocationCallOrder[0]).toBeLessThan(clusters.idle.mock.invocationCallOrder[0]!);
    expect(clusters.idle).toHaveBeenCalledWith('machine-desk');
  });

  it('marks nothing gone when nothing is leaving, as when a setup piece is done with the cluster', async () => {
    const clusters = records();
    expect(await streamWith(clusters).EngineMachineClusterIdleActivity({ clusterId: 'machine-desk' })).toBe(true);
    expect(clusters.gone).not.toHaveBeenCalled();
  });

  it('fails for good where this Koala keeps no machine clusters', async () => {
    await expect(streamWith().EngineMachineClusterIdleActivity({ clusterId: 'machine-desk' })).rejects.toThrow('keeps no machine clusters');
  });
});
