import { randomUUID } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import type { Persona } from '@koala/agent-engine';
import type { ToolHandler } from '@koala/engine-core';
import { createEventBus } from '@koala/agent-engine';
import { createEngineActivities, createStreamActivities } from '../engine-host/temporal/activities.js';
import { DEFAULT_STREAM_TASK_QUEUE, groveRunId, workflowOfRun, type ProcedureRunInput, type RecordTracesArgs } from '../engine-host/temporal/contracts.js';
import { temporalWorkflowStarter } from '../engine-host/temporal/workflow-starter.js';
import { createHostNodes, hostNodesFor } from '../engine-host/nodes/index.js';
import { inMemoryConversations } from '../engine-host/nodes/conversation-nodes.js';
import { directoryFromDatabase } from '../engine-host/registries/agent-directory.js';
import { createEffortTracker } from '../engine-host/registries/effort.js';
import { modelsStartingWith, registryWithCopies } from '../engine-host/testing/runs-with-copies.js';
import { createRunStarter } from '../engine-host/registries/run-starter.js';
import { createToolRuntime } from '../engine-host/tools/tool-runtime.js';
import { NO_MEMORIES } from '../engine-host/testing/host-fixtures.js';
import { ENGINE_TOOL_SEEDS, runCopiesFor } from '../engine/index.js';
import { agentServiceOn, saveAgent } from '../engine/testing/agent-service.js';
import { byPerson, procedureServiceOn } from '../engine/testing/procedure-service.js';
import { grantsOver } from '../engine/testing/run-grants.js';
import { asPerson } from '../platform/lib/permissions.js';
import { testDatabase } from '../platform/lib/test-database.js';
import type { Database } from '../platform/lib/db-interface.js';
import { realTemporalEnvironment } from './testing/temporal-test-env.js';
import { environmentForFile, testWorker } from './testing/test-worker.js';
import type { AgentRunOutcome } from '../engine-host/temporal/contracts.js';

const OWNER = 'user-1';
const place = environmentForFile(() => realTemporalEnvironment());

interface Reply { content?: string; call?: { name: string; arguments?: Record<string, unknown> } }
type Step = Reply | (() => Promise<Reply>);
interface Asked { system: string; tools: { name: string; description: string }[]; model: string; heard: string }

const persona = (slug: string, over: Partial<Persona> = {}): Persona => ({
  slug, name: slug, description: `${slug} works`, version: '1', prompt: `You are ${slug}, as first written.`, guidance: '', returns: '', failures: [],
  procedure: 'tool-rounds', tools: ['list_tasks'], environment: {}, ...over,
});

const answered = (reply: Reply, turn: number): Response => ({
  ok: true, status: 200, headers: new Headers(), text: async () => '',
  body: (async function* () {
    yield `data: ${JSON.stringify({ choices: [{ delta: reply.call
      ? { tool_calls: [{ index: 0, id: `call-${turn}`, function: { name: reply.call.name, arguments: JSON.stringify(reply.call.arguments ?? {}) } }] }
      : { content: reply.content } , finish_reason: reply.call ? 'tool_calls' : 'stop' }] })}\n\n`;
  })(),
}) as unknown as Response;

const rewriteListTasks = (db: Database): Promise<unknown> =>
  db.engine.saveEngineTool({ ...ENGINE_TOOL_SEEDS.find((tool) => tool.name === 'list_tasks')!, ownerId: OWNER, summary: 'Lists nothing at all', guidance: 'Rewritten.' });

async function rig(steps: Step[] | ((toolAnswers: number) => Reply), options: { handler?: ToolHandler; continueAfterEvents?: number } = {}) {
  const db: Database = await testDatabase();
  const grants = grantsOver(db.engine);
  const asked: Asked[] = [];
  const traces: RecordTracesArgs[] = [];
  const inputs: ProcedureRunInput[] = [];
  const { models, chosen } = modelsStartingWith('first-model');
  const queue = `run-copies-${randomUUID().slice(0, 8)}`;
  const fetchImpl = (async (_url: string, init: { body: string }) => {
    const body = JSON.parse(init.body) as { model: string; messages: { role: string; content: string }[]; tools?: { function: { name: string; description: string } }[] };
    const turn = asked.push({
      model: body.model,
      system: body.messages.find((message) => message.role === 'system')?.content ?? '',
      tools: (body.tools ?? []).map((tool) => ({ name: tool.function.name, description: tool.function.description })),
      heard: body.messages.at(-1)?.content ?? '',
    });
    if (typeof steps === 'function') return answered(steps(body.messages.filter((message) => message.role === 'tool').length), turn);
    const step = steps[turn - 1] ?? { content: 'this test expected no more questions' };
    return answered(typeof step === 'function' ? await step() : step, turn);
  }) as unknown as typeof fetch;

  const process = () => {
    const registry = registryWithCopies(db);
    const copies = runCopiesFor(db.engine, { models });
    const tools = createToolRuntime({ registry, grants, handlers: { list_tasks: options.handler ?? (async () => ({ ok: true, digest: 'no tasks', content: 'no tasks' })) } });
    const nodes = createHostNodes({ registry, grants, models, tools, fetchImpl, conversations: inMemoryConversations(), memories: NO_MEMORIES, environments: { describe: async () => ({ kind: 'none', egress: false }), release: async () => undefined } });
    const bus = createEventBus({ retain: 0 });
    const shared = { registry, bus, endpoints: { forAgent: async () => { throw new Error('nothing here hands over'); } } };
    const engine = createEngineActivities({
      ...shared, grants, copies, tools,
      merges: { run: async () => ({}) }, environments: { describe: async () => ({ kind: 'none', egress: false }) } as never,
      hostNodes: hostNodesFor(nodes, ['activity', 'sandbox']),
      effort: createEffortTracker({ models, registry, store: { save: (effort) => db.engine.saveRunEffort(effort) } }),
      traces: { record: async (args) => { traces.push(args); } },
    });
    const stream = createStreamActivities({ ...shared, streamNodes: hostNodesFor(nodes, ['stream']) });
    const runs = createRunStarter({
      registry, copies, grants, models, taskQueue: queue,
      principal: async (ownerId) => asPerson(ownerId), machines: async () => undefined,
      workflows: () => {
        const starter = temporalWorkflowStarter(place.env.client.workflow);
        return { ...starter, start: async (type, how) => {
          const input = { ...(how.args[0] as ProcedureRunInput), ...(options.continueAfterEvents ? { continueAfterEvents: options.continueAfterEvents } : {}) };
          inputs.push(input);
          return starter.start(type, { ...how, args: [input] });
        } };
      },
    });
    return { engine, stream, runs, copies };
  };

  const workers = async (from: ReturnType<typeof process>) => {
    const both = await Promise.all([
      testWorker(place.env, {taskQueue: queue, workflows: 'AgentRunWorkflow.ts', activities: from.engine }),
      testWorker(place.env, {taskQueue: DEFAULT_STREAM_TASK_QUEUE, activities: from.stream }),
    ]);
    const running = both.map((worker) => worker.run());
    return async () => {
      for (const worker of both) worker.shutdown();
      await Promise.all(running);
    };
  };

  const service = agentServiceOn(db);
  const save = async (agent: Persona) => {
    const saved = await saveAgent(service, OWNER, agent);
    if (!saved.saved) throw new Error(`not saved: ${JSON.stringify(saved)}`);
    return saved.agent;
  };
  const edit = async (slug: string, over: Partial<Persona>) => save({ ...(await service.get(OWNER, slug))!, ...over });
  const ended = async (runId: string): Promise<AgentRunOutcome> => {
    const outcome = await place.env.client.workflow.getHandle(workflowOfRun(runId)).result() as AgentRunOutcome;
    if (typeof steps !== 'function' && asked.length > steps.length) throw new Error(`the model was asked ${asked.length} times, and this test expected ${steps.length} at most`);
    return outcome;
  };
  const run = async (agentSlug: string, over: { runId?: string } = {}) => {
    const from = process();
    const stop = await workers(from);
    try {
      const { runId } = await from.runs.start({ ownerId: OWNER, agentSlug, message: 'Go.', startedBy: 'person', ...(over.runId ? { runId: over.runId } : {}) });
      return { runId, outcome: await ended(runId) };
    } finally {
      await stop();
    }
  };
  return { db, asked, traces, inputs, chosen, grants, process, workers, save, edit, run, ended, directory: directoryFromDatabase(db) };
}

const LISTS: Reply = { call: { name: 'list_tasks' } };
const DONE: Reply = { content: 'done' };

describe('a run works from the copy it took when it started', () => {
  it('keeps the prompt, the tools\' descriptions and the model it began with at its next step, and the next run takes the newest', async () => {
    const made = await rig([
      LISTS,
      DONE,
      DONE,
    ], { handler: async () => { await between(); return { ok: true, digest: 'no tasks', content: 'no tasks' }; } });
    const between = async () => {
      await made.edit('digger', { prompt: 'You are digger, rewritten.' });
      await rewriteListTasks(made.db);
      made.chosen.model = 'second-model';
    };
    await made.save(persona('digger'));

    expect((await made.run('digger')).outcome).toMatchObject({ outcome: 'ok' });
    expect(made.asked).toHaveLength(2);
    expect(made.asked.map((one) => one.system.includes('You are digger, as first written.'))).toEqual([true, true]);
    expect(made.asked[1]!.tools).toEqual(made.asked[0]!.tools);
    expect(made.asked.map((one) => one.model)).toEqual(['first-model', 'first-model']);

    await made.run('digger');
    expect(made.asked[2]).toMatchObject({ system: expect.stringContaining('You are digger, rewritten.') as string, model: 'second-model', tools: [{ name: 'list_tasks', description: 'Lists nothing at all. Rewritten.' }] });
  });

  it('meets the same sub-agent at every hand-off, however it was edited between them', async () => {
    const made = await rig([
      { call: { name: 'helper', arguments: { message: 'one' } } },
      { content: 'one is done' },
      async () => { await made.edit('helper', { prompt: 'You are helper, rewritten.', procedure: 'research' }); return { call: { name: 'helper', arguments: { message: 'two' } } }; },
      { content: 'two is done' },
      DONE,
    ]);
    await made.save(persona('helper'));
    await made.save(persona('boss', { agents: ['helper'] }));

    const { runId, outcome } = await made.run('boss');

    expect(outcome).toMatchObject({ outcome: 'ok' });
    const helpers = made.asked.filter((one) => one.system.includes('You are helper'));
    expect(helpers.map((one) => one.system.includes('as first written'))).toEqual([true, true]);
    const ofHelper = made.traces.filter((one) => one.runId.startsWith(`${runId}-helper`));
    expect(new Set(ofHelper.map((one) => one.procedureId))).toEqual(new Set(['tool-rounds']));
    expect(new Set(ofHelper.map((one) => one.agentContentName)).size).toBe(1);
    expect(new Set(made.traces.map((one) => one.copyContentName))).toEqual(new Set([made.inputs[0]!.ticket.copy]));
    for (const id of new Set(ofHelper.map((one) => one.runId))) {
      expect(await made.process().copies.procedureOfRun(OWNER, id)).toMatchObject({ id: 'tool-rounds' });
    }
  });

  it('keeps its copy across a new history and a worker that was restarted, and carries only the copy\'s name', async () => {
    let called!: () => void;
    const first = new Promise<void>((resolve) => { called = resolve; });
    const made = await rig((toolAnswers) => (toolAnswers < 2 ? LISTS : DONE), { continueAfterEvents: 1, handler: async () => { called(); return { ok: true, digest: 'no tasks', content: 'no tasks' }; } });
    await made.save(persona('digger'));

    const before = made.process();
    const stop = await made.workers(before);
    const { runId } = await before.runs.start({ ownerId: OWNER, agentSlug: 'digger', message: 'Go.', startedBy: 'person' });
    const firstRun = (await place.env.client.workflow.getHandle(runId).describe()).runId;
    await first;
    await stop();
    await made.edit('digger', { prompt: 'You are digger, rewritten.' });
    await rewriteListTasks(made.db);
    const stopAgain = await made.workers(made.process());
    const outcome = await made.ended(runId);
    await stopAgain();

    expect(outcome).toMatchObject({ outcome: 'ok' });
    expect((await place.env.client.workflow.getHandle(runId, firstRun).describe()).status.name).toBe('CONTINUED_AS_NEW');
    expect(made.asked.length).toBeGreaterThanOrEqual(3);
    expect(made.asked.filter((one) => !one.system.includes('as first written'))).toEqual([]);
    expect(new Set(made.asked.map((one) => JSON.stringify(one.tools))).size).toBe(1);
    expect(made.asked[0]!.tools.map((tool) => tool.name)).toEqual(['list_tasks']);
    expect(made.inputs[0]!.ticket.copy).toMatch(/^[0-9a-f]{64}$/);
    expect(JSON.stringify(made.inputs[0])).not.toContain('as first written');
  });

  it('is refused a tool that was taken away while it was going, and is not offered it again', async () => {
    const made = await rig([
      async () => { await made.directory.setTools(OWNER, 'digger', []); return LISTS; },
      DONE,
    ]);
    await made.save(persona('digger'));

    expect((await made.run('digger')).outcome).toMatchObject({ outcome: 'ok' });
    expect(made.asked[0]!.tools.map((tool) => tool.name)).toEqual(['list_tasks']);
    expect(made.asked[1]).toMatchObject({ tools: [], heard: expect.stringContaining('list_tasks was taken away from digger while this run was going') as string });
  });

  it('does not take up a tool it was given while it was going, and the next run does', async () => {
    const made = await rig([
      async () => { await made.edit('digger', { tools: ['list_tasks', 'task_status'] }); return LISTS; },
      { call: { name: 'task_status' } },
      DONE,
      DONE,
    ]);
    await made.save(persona('digger'));

    await made.run('digger');
    expect(made.asked[1]!.tools.map((tool) => tool.name)).toEqual(['list_tasks']);
    expect(made.asked[2]!.heard).toContain('task_status was given to digger after this run started');
    await made.run('digger');
    expect(made.asked[3]!.tools.map((tool) => tool.name).sort()).toEqual(['list_tasks', 'task_status']);
  });

  it('records exactly the versions it used, which the numbers open', async () => {
    const made = await rig([async () => { await made.edit('digger', { prompt: 'You are digger, rewritten.' }); return DONE; }]);
    const saved = await made.save(persona('digger'));
    const procedures = procedureServiceOn(made.db, { known: async () => ({ tools: new Set(ENGINE_TOOL_SEEDS.map((tool) => tool.name)), agents: new Set() }) });
    const shown = (await procedures.get(OWNER, 'tool-rounds'))!;
    const mine = await procedures.save(OWNER, 'tool-rounds', { ...shown.procedure, name: 'My rounds' }, { by: byPerson(OWNER), from: shown.contentName });
    if (!mine.saved) throw new Error('the procedure was not saved');

    const { runId } = await made.run('digger');

    const [trace] = made.traces.filter((one) => one.runId === runId);
    expect(trace).toMatchObject({ procedureContentName: mine.contentName, agentContentName: saved.contentName });
    expect(await made.process().copies.used(OWNER, trace!.copyContentName!, { agentSlug: 'digger', procedureId: 'tool-rounds' })).toMatchObject({
      procedure: { number: Number(mine.procedure.version) }, agent: { number: 1 }, tools: [{ id: 'leave_handover_note' }, { id: 'list_tasks' }],
    });
    expect((await made.db.engine.getRunEffort(OWNER, 'tool-rounds'))[0]).toMatchObject({ runId, copyContentName: trace!.copyContentName });
  });

  it('that grows a tree starts each story on the newest agent, as each story is a run of its own', async () => {
    const made = await rig([
      { call: { name: 'helper', arguments: { message: 'story one' } } },
      { content: 'one is done' },
      async () => { await made.edit('helper', { prompt: 'You are helper, rewritten.' }); return { call: { name: 'helper', arguments: { message: 'story two' } } }; },
      { content: 'two is done' },
      DONE,
    ]);
    await made.save(persona('helper'));
    await made.save(persona('gardener', { agents: ['helper'] }));

    await made.run('gardener', { runId: groveRunId('tree-1', 'abc') });

    const helpers = made.asked.filter((one) => one.system.includes('You are helper'));
    expect(helpers.map((one) => one.system.includes('rewritten'))).toEqual([false, true]);
  });
});
