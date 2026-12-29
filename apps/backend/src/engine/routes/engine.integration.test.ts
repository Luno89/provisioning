import { anyOf, arrayWith, containing, matching, objectWith } from '../../platform/lib/test-matchers.js';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import axios from 'axios';
import { mountRouter, TEST_USER, type Harness } from '../../platform/routes/test-harness.js';
import { engineRouter, extensionSummary, type EngineRouterDeps } from './engine.js';
import { createAgentRegistry, createRunStarter, type WorkflowStarter, type Task } from '../../engine-host/index.js';
import type { Database } from '../../platform/lib/db-interface.js';
import { conversationBinding } from '../../engine-host/conversation-binding.js';
import { INTERACTIVE_CHAT_V4, RESEARCH_V2 } from '@koala/agent-engine/procedure';
import { ExtensionService } from '../services/ExtensionService.js';
import { procedureSavesFor } from '../services/ProcedureSaves.js';
import { testDatabase } from '../../platform/lib/test-database.js';
import { ApprovalService } from '../services/ApprovalService.js';
import { INSTALLED_EXTENSIONS, platformCatalogue, platformGroups } from '../../extensions/installed.js';
import { defineGroup } from '@koala/agent-engine/procedure';
import { ConversationTurnService } from '../services/ConversationTurnService.js';
import { copiesIn, grantsHeldInMemory, runsActingAsTheirOwner } from '../testing/run-grants.js';
import { asPerson } from '../../platform/lib/permissions.js';
import { contentNameOf } from '../../platform/lib/canonical.js';
import { procedureContents } from '../lib/definition-versions.js';

const runOf = async (db: Database, runId: string, ownerId: string): Promise<void> => {
  await db.engine.appendTurnLog({ turnId: runId, ownerId, seq: 1, at: 'now', events: [] });
  await db.engine.saveRunGrant({ id: `grant-${runId}`, ownerId, personId: ownerId, runId, principal: asPerson(ownerId), scope: {}, startedBy: 'person', state: 'live', issuedAt: 'now' });
};

const HARNESS_GRANTS = grantsHeldInMemory();

type Summary = ReturnType<typeof extensionSummary>;

type ListedTask = Task & { ready: boolean; waitingOn: { id: string; title: string; status: string }[] };

let tasks: Task[] = [];

const taskAccess = {
  list: async (ownerId: string) => tasks.filter((task) => task.ownerId === ownerId),
  save: async (task: Task) => {
    const index = tasks.findIndex((candidate) => candidate.id === task.id);
    if (index >= 0) tasks[index] = task;
    else tasks.push(task);
  },
};

const seedTask = (over: Partial<Task> & Pick<Task, 'id'>): Task => {
  const task: Task = {
    ownerId: 'test-user',
    title: over.id,
    doneMeans: 'it works',
    dependsOn: [],
    status: 'proposed',
    runs: [],
    createdAt: 'now',
    updatedAt: 'now',
    ...over,
  };
  tasks.push(task);
  return task;
};

beforeEach(() => {
  tasks = [];
});


const roundsOfTools = () => ['model-turn', 'tool-loop'].map((id) => platformGroups().find((group) => group.id === id));

let harnessDb: Database | undefined;

function harnessWith(workflows: WorkflowStarter | undefined, extensions?: EngineRouterDeps['extensions']) {
  const registry = createAgentRegistry();
  const runs = createRunStarter({
    ...runsActingAsTheirOwner(HARNESS_GRANTS),
    registry,
    workflows: () => workflows,
    newRunId: () => 'run-fixed',
  });

  return mountRouter({
    prefix: '/api/engine',
    router: (db) => {
      harnessDb = db;
      return engineRouter({ runs, conversations: () => db.engine.getConversations(), projects: () => db.projects.getProjects(), registry, approvals: new ApprovalService({ store: db.engine, runs }), tasks: taskAccess, traces: { list: (ownerId, runId) => db.engine.getRunTraces(ownerId, runId), used: (ownerId, runId) => copiesIn(db.engine).usedByRun(ownerId, runId) }, ...(extensions ? { extensions } : {}) });
    },
  });
}

const starter = (): WorkflowStarter & { start: ReturnType<typeof vi.fn>; signal: ReturnType<typeof vi.fn> } => ({
  start: vi.fn(async (_type: string, options: { workflowId: string }) => ({ workflowId: options.workflowId })),
  signal: vi.fn(async () => undefined),
});

describe('engine routes', () => {
  it('serves each installed extension\'s vocabulary and whether the caller has it on, and switches one for them', async () => {
    const own = await testDatabase();
    const h = await harnessWith(undefined, new ExtensionService({ store: own.engine, saves: procedureSavesFor(own), installed: INSTALLED_EXTENSIONS }));
    const res = await axios.get<Summary[]>(h.url('/api/engine/extensions'));

    expect(res.status).toBe(200);
    const grove = res.data.find((extension) => extension.id === 'grove');
    expect(grove).toMatchObject({ requires: ['platform'], personas: arrayWith(['grove', 'grove-leaf']), procedures: arrayWith(['grove-run', 'grove-leaf']) });
    expect(grove?.operations).toEqual(JSON.parse(JSON.stringify(INSTALLED_EXTENSIONS.find((extension) => extension.id === 'grove')!.operations)));
    expect(res.data.map((extension) => [extension.id, extension.enabled, extension.alwaysOn])).toEqual([['platform', true, true], ['grove', true, false], ['workspace', true, false], ['mcp', true, false], ['external-agents', true, false], ['releases', true, false], ['monitoring', true, false], ['files', true, false], ['provision', true, true]]);

    const needed = await axios.put<{ error: string }>(h.url('/api/engine/extensions/grove/enabled'), { enabled: false }, { validateStatus: () => true });
    expect(needed.status).toBe(409);
    expect(needed.data.error).toMatch(/Workspace needs Grove/);
    await axios.put(h.url('/api/engine/extensions/workspace/enabled'), { enabled: false });
    const off = await axios.put<Summary[]>(h.url('/api/engine/extensions/grove/enabled'), { enabled: false });
    expect(off.data.find((extension) => extension.id === 'grove')?.enabled).toBe(false);
    const refused = await axios.put(h.url('/api/engine/extensions/platform/enabled'), { enabled: false }, { validateStatus: () => true });
    expect(refused.status).toBe(409);
    const unread = await axios.put(h.url('/api/engine/extensions/grove/enabled'), { enabled: 'yes' }, { validateStatus: () => true });
    expect(unread.status).toBe(400);
    await h.close();
  });

  it('makes an extension of the caller\'s own, publishes a group into it as versioned operations, and refuses what it must', async () => {
    const own = await testDatabase();
    const h = await harnessWith(undefined, new ExtensionService({ store: own.engine, saves: procedureSavesFor(own), installed: INSTALLED_EXTENSIONS, catalogue: platformCatalogue, sharedGroups: platformGroups }));
    const shout = defineGroup('shout', {
      title: 'Shout', describe: 'Passes it on.',
      inputs: { text: { type: 'text', describe: 'What to say.', required: true } },
      outputs: {},
      exits: { done: { describe: 'Said.' }, quiet: { describe: 'Nothing said.' } },
    }, (g) => {
      const said = g.condition('said', { value: g.inputs.text }, { expression: 'not empty(value)' });
      g.start(said);
      said.on('true', g.exits.done);
      said.on('false', g.exits.quiet);
      g.layout({ said: [0, 0] });
    });

    const made = await axios.post<Summary[]>(h.url('/api/engine/extensions'), { id: 'loud', title: 'Loud' });
    expect(made.data.find((extension) => extension.id === 'loud')).toMatchObject({ authored: true, enabled: true, latest: [] });
    expect((await axios.post(h.url('/api/engine/extensions'), { id: 'grove', title: 'Mine' }, { validateStatus: () => true })).status).toBe(400);

    const first = await axios.post(h.url('/api/engine/extensions/loud/operations'), { name: 'shout', group: shout });
    expect(first.data).toEqual({ id: 'loud.shout@1', version: 1, moved: [] });
    const second = await axios.post<{ id: string }>(h.url('/api/engine/extensions/loud/operations'), { name: 'shout', group: shout });
    expect(second.data.id).toBe('loud.shout@2');
    const listed = (await axios.get<Summary[]>(h.url('/api/engine/extensions'))).data.find((extension) => extension.id === 'loud');
    expect(listed).toMatchObject({ version: '2', latest: ['loud.shout@2'] });
    expect(listed?.groups.map((group) => group.id)).toEqual(['loud.shout@1', 'loud.shout@2']);

    expect((await axios.post(h.url('/api/engine/extensions/loud/operations'), { name: 'Shout!', group: shout }, { validateStatus: () => true })).status).toBe(400);
    expect((await axios.post(h.url('/api/engine/extensions/loud/operations'), { name: 'shout' }, { validateStatus: () => true })).status).toBe(400);
    expect((await axios.post(h.url('/api/engine/extensions/nope/operations'), { name: 'shout', group: shout }, { validateStatus: () => true })).status).toBe(404);

    const bundled = await axios.put<Summary[]>(h.url('/api/engine/extensions/loud'), { title: 'Louder' });
    expect(bundled.data.find((extension) => extension.id === 'loud')?.title).toBe('Louder');
    const gone = await axios.delete<Summary[]>(h.url('/api/engine/extensions/loud/operations/shout'));
    expect(gone.data.find((extension) => extension.id === 'loud')?.latest).toEqual([]);
    const deleted = await axios.delete<Summary[]>(h.url('/api/engine/extensions/loud'));
    expect(deleted.data.map((extension) => extension.id)).toEqual(['platform', 'grove', 'workspace', 'mcp', 'external-agents', 'releases', 'monitoring', 'files', 'provision']);
    await h.close();
  });

  it('lists the agents a user can run', async () => {
    const workflows = starter();
    const h: Harness = await harnessWith(workflows);

    const res = await axios.get<{ slug: string }[]>(h.url('/api/engine/agents'));

    expect(res.status).toBe(200);
    expect(res.data.map((a) => a.slug).sort())
      .toEqual(['agent-builder', 'antigravity', 'check-writer', 'delivery', 'executor', 'grove', 'grove-leaf', 'grove-paper', 'grove-paper-leaf', 'judge', 'koala', 'leaf-judge', 'mcp-capture', 'memory-keeper', 'paper-writer', 'planner', 'provision', 'release', 'release-replace', 'release-roll-back', 'release-sign-in', 'research', 'workspace']);
    expect(res.data.find((a) => a.slug === 'koala')).toMatchObject({ mine: false });

    await h.close();
  });

  it('starts a run and reports which loop it is running', async () => {
    const workflows = starter();
    const h: Harness = await harnessWith(workflows);

    const res = await axios.post(h.url('/api/engine/runs'), { agent: 'koala', message: 'hello there' });

    expect(res.status).toBe(201);
    expect(res.data).toEqual({ runId: 'run-fixed', agentSlug: 'koala', loopId: 'interactive-chat' });

    expect(workflows.start).toHaveBeenCalledWith('AgentRunWorkflow', objectWith({
      workflowId: 'run-fixed',
      taskQueue: 'engine-queue',
    }));

    const [, options] = workflows.start.mock.calls[0] as [string, { args: [Record<string, unknown>] }];
    expect(options.args[0]).toEqual({
      ticket: { runId: 'run-fixed', depth: 0, ownerId: 'test-user', grantId: anyOf(String), agentSlug: 'koala', trigger: 'user', copy: matching(/^[0-9a-f]{64}$/) },
      procedure: { ...INTERACTIVE_CHAT_V4, groups: roundsOfTools() },
      inputs: { message: 'hello there' },
      contentNames: { procedure: contentNameOf(procedureContents(INTERACTIVE_CHAT_V4)), agent: anyOf(String) },
    });
    const { grantId } = (options.args[0] as { ticket: { grantId: string } }).ticket;
    expect(await HARNESS_GRANTS.grant(grantId)).toMatchObject({ runId: 'run-fixed', principal: { kind: 'person', id: 'test-user', claims: [{ role: 'person' }] }, startedBy: 'person', state: 'live' });

    await h.close();
  });

  it('runs a chosen procedure in place of the agent\'s own, and says when that procedure does not exist', async () => {
    const workflows = starter();
    const h: Harness = await harnessWith(workflows);

    const res = await axios.post(h.url('/api/engine/runs'), { agent: 'koala', message: 'hi', procedure: 'research' });
    const [, options] = workflows.start.mock.calls[0] as [string, { args: [{ procedure: { id: string } }] }];

    expect(res.status).toBe(201);
    expect(options.args[0].procedure).toEqual({ ...RESEARCH_V2, groups: roundsOfTools() });
    await expect(axios.post(h.url('/api/engine/runs'), { agent: 'koala', message: 'hi', procedure: 'nowhere' }))
      .rejects.toMatchObject({ response: { status: 404, data: { error: containing('nowhere') } } });

    await h.close();
  });

  it('hands a conversation about a tree that tree, decided by the conversation and never by the caller', async () => {
    const workflows = starter();
    let db: Database | undefined;
    const h: Harness = await mountRouter({
      prefix: '/api/engine',
      router: (database) => {
        db = database;
        const runs = createRunStarter({ ...runsActingAsTheirOwner(), registry: createAgentRegistry(), workflows: () => workflows, newRunId: () => 'run-fixed', binding: conversationBinding(database) });
        return engineRouter({ runs, conversations: () => database.engine.getConversations(), projects: () => database.projects.getProjects(), registry: createAgentRegistry(), approvals: new ApprovalService({ store: { whoseRun: async () => ({ ownerId: TEST_USER.id, askerId: TEST_USER.id }), runOrigin: async () => undefined, allowToolInConversation: async () => true }, runs }) });
      },
    });
    const stamp = new Date().toISOString();
    await db!.projects.saveTree({ id: 'tree-1', ownerId: TEST_USER.id, name: 'Greeter', type: 'software', goal: 'greets', projectIds: [], createdAt: stamp, updatedAt: stamp });
    await db!.projects.saveBranch({ id: 'b1', ownerId: TEST_USER.id, treeId: 'tree-1', title: 'Core', createdAt: stamp, updatedAt: stamp });
    await db!.projects.saveLeaf({ id: 'l1', ownerId: TEST_USER.id, branchId: 'b1', title: 'Hello', body: 'hello.txt says hello', status: 'pending', createdAt: stamp, updatedAt: stamp });
    await db!.engine.saveConversation({ id: 'about-tree', ownerId: TEST_USER.id, title: 't', treeId: 'tree-1', messages: [], createdAt: stamp, updatedAt: stamp });
    await db!.engine.saveConversation({ id: 'free', ownerId: TEST_USER.id, title: 't', messages: [], createdAt: stamp, updatedAt: stamp });

    const inputsOf = async (conversationId: string, inputs: Record<string, unknown>) => {
      workflows.start.mockClear();
      await axios.post(h.url('/api/engine/runs'), { agent: 'koala', message: 'more please', conversationId, inputs });
      const [, options] = workflows.start.mock.calls[0] as [string, { args: [{ inputs: Record<string, unknown> }] }];
      return options.args[0].inputs;
    };

    const bound = await inputsOf('about-tree', { conversationId: 'about-tree', treeId: 'forged' });
    expect(bound.treeId).toBe('tree-1');
    expect(bound.tree).toContain('Tree "Greeter" (tree-1)');
    expect(bound.tree).toContain('Hello (l1) [pending, 0/0 tasks done] — hello.txt says hello');

    const free = await inputsOf('free', { conversationId: 'free', treeId: 'forged', tree: 'forged', projectId: 'forged' });
    expect(free).toEqual({ conversationId: 'free', message: 'more please' });

    await db!.projects.saveProjectInfo({ id: 'proj-1', name: 'gateway', ownerId: TEST_USER.id, appType: 'local', createdAt: stamp } as never);
    await db!.engine.saveConversation({ id: 'about-project', ownerId: TEST_USER.id, title: 't', projectId: 'proj-1', messages: [], createdAt: stamp, updatedAt: stamp });
    const project = await inputsOf('about-project', { conversationId: 'about-project' });
    expect(project.projectId).toBe('proj-1');
    expect(project.project).toContain('Project "gateway" (proj-1)');
    expect(project.treeId).toBeUndefined();

    await db!.projects.saveTree({ id: 'tree-2', ownerId: TEST_USER.id, name: 'Shop', type: 'software', goal: 'sells', projectIds: ['proj-1'], createdAt: stamp, updatedAt: stamp });
    await db!.projects.saveBranch({ id: 'b2', ownerId: TEST_USER.id, treeId: 'tree-2', title: 'Pay', createdAt: stamp, updatedAt: stamp });
    await db!.engine.saveConversation({ id: 'about-homed-tree', ownerId: TEST_USER.id, title: 't', treeId: 'tree-2', messages: [], createdAt: stamp, updatedAt: stamp });
    await db!.engine.saveConversation({ id: 'about-feature', ownerId: TEST_USER.id, title: 't', branchId: 'b2', messages: [], createdAt: stamp, updatedAt: stamp });
    expect((await inputsOf('about-homed-tree', { conversationId: 'about-homed-tree' })).projectId, 'a chat about a tree is the work of the project the tree is homed in').toBe('proj-1');
    expect((await inputsOf('about-feature', { conversationId: 'about-feature' })).projectId, 'and so is a chat about one of its features').toBe('proj-1');
    expect((await inputsOf('about-tree', { conversationId: 'about-tree' })).projectId, 'a tree homed in no project names none').toBeUndefined();

    await h.close();
  });

  it('asks Koala about a message already posted in a channel, answering it in place and only once', async () => {
    const workflows = starter();
    let db: Database | undefined;
    const h: Harness = await mountRouter({
      prefix: '/api/engine',
      router: (database) => {
        db = database;
        const turns = new ConversationTurnService({ store: database.engine, log: database.engine, running: async () => true, posted: () => undefined });
        let n = 0;
        const runs = createRunStarter({ ...runsActingAsTheirOwner(), registry: createAgentRegistry(), workflows: () => workflows, newRunId: () => `run-${(n += 1)}`, turns });
        return engineRouter({ runs, conversations: () => database.engine.getConversations(), projects: () => database.projects.getProjects(), registry: createAgentRegistry(), approvals: new ApprovalService({ store: { whoseRun: async () => ({ ownerId: TEST_USER.id, askerId: TEST_USER.id }), runOrigin: async () => undefined, allowToolInConversation: async () => true }, runs }) });
      },
    });
    const stamp = '2026-10-11T17:59:09.231Z';
    await db!.engine.saveConversation({ id: 'channel-p1', ownerId: TEST_USER.id, title: 'Shop', kind: 'channel', projectId: 'p1', messages: [
      { role: 'user', author: { kind: 'person', id: TEST_USER.id }, content: 'add an e2e test', at: stamp },
    ], createdAt: stamp, updatedAt: stamp } as never);
    const ask = (body: Record<string, unknown>) => axios.post<{ error?: string }>(h.url('/api/engine/runs'), { agent: 'koala', message: 'add an e2e test', conversationId: 'channel-p1', ...body }, { validateStatus: () => true });

    const asked = await ask({ asks: stamp });
    expect(asked.status).toBe(201);
    const after = await db!.engine.getConversation(TEST_USER.id, 'channel-p1');
    expect(after!.messages.map((one) => [one.content, one.runId])).toEqual([['add an e2e test', 'run-1']]);
    expect(after!.liveTurn).toMatchObject({ runId: 'run-1' });

    const again = await ask({ asks: stamp });
    expect(again.status).toBe(409);
    expect(again.data.error).toMatch(/not been asked about/);
    expect(workflows.start).toHaveBeenCalledTimes(1);
    expect((await ask({ asks: 7 })).status).toBe(400);
    expect((await axios.post(h.url('/api/engine/runs'), { agent: 'koala', message: 'hi', asks: stamp }, { validateStatus: () => true })).status).toBe(400);

    await h.close();
  });

  it('rejects a run with no agent or no message', async () => {
    const h: Harness = await harnessWith(starter());

    await expect(axios.post(h.url('/api/engine/runs'), { message: 'hi' }))
      .rejects.toMatchObject({ response: { status: 400 } });
    await expect(axios.post(h.url('/api/engine/runs'), { agent: 'koala', message: '  ' }))
      .rejects.toMatchObject({ response: { status: 400 } });

    await h.close();
  });

  it('says which agent is missing rather than failing obscurely', async () => {
    const h: Harness = await harnessWith(starter());

    await expect(axios.post(h.url('/api/engine/runs'), { agent: 'ghost', message: 'hi' }))
      .rejects.toMatchObject({ response: { status: 404, data: { error: containing('ghost') } } });

    await h.close();
  });

  it('reports plainly when Temporal is not connected instead of hanging', async () => {
    const h: Harness = await harnessWith(undefined);

    await expect(axios.post(h.url('/api/engine/runs'), { agent: 'koala', message: 'hi' }))
      .rejects.toMatchObject({ response: { status: 503 } });

    await h.close();
  });

  it('returns only the caller\'s traces for a run, in order', async () => {
    let db: Database | undefined;
    const h = await mountRouter({
      prefix: '/api/engine',
      router: (database) => {
        db = database;
        const runs = createRunStarter({ ...runsActingAsTheirOwner(), registry: createAgentRegistry(), workflows: () => undefined });
        return engineRouter({ runs, conversations: () => database.engine.getConversations(), projects: () => database.projects.getProjects(), registry: createAgentRegistry(), approvals: new ApprovalService({ store: database.engine, runs }), traces: { list: (ownerId, runId) => database.engine.getRunTraces(ownerId, runId), used: (ownerId, runId) => copiesIn(database.engine).usedByRun(ownerId, runId) } });
      },
    });
    const trace = (sequence: number, ownerId: string) => ({
      sequence, step: sequence, node: `n${sequence}`, origin: `n${sequence}`, kind: 'finish', role: 'step' as const, cleanup: false,
      startedAt: 0, durationMs: 1, inputs: {}, runId: 'run-1', ownerId, agentSlug: 'koala', procedureId: 'p', procedureVersion: '1',
    });
    await db!.engine.saveRunTraces([trace(2, TEST_USER.id), trace(1, TEST_USER.id), trace(3, 'someone-else')]);

    const res = await axios.get<{ traces: { node: string }[] }>(h.url('/api/engine/runs/run-1/traces'));

    expect(res.data.traces.map((entry) => entry.node)).toEqual(['n1', 'n2']);
    await h.close();
  });

  it('signals an answer back into a waiting run, and only into the person\'s own', async () => {
    const workflows = starter();
    const h: Harness = await harnessWith(workflows);
    await runOf(harnessDb!, 'run-1', TEST_USER.id);
    await runOf(harnessDb!, 'run-theirs', 'someone-else');

    const res = await axios.post(h.url('/api/engine/runs/run-1/answer'), { nodeId: 'ask', value: 'staging' });

    expect(res.status).toBe(200);
    expect(workflows.signal).toHaveBeenCalledWith('run-1', 'answer', { nodeId: 'ask', value: 'staging' });
    const theirs = await axios.post(h.url('/api/engine/runs/run-theirs/answer'), { nodeId: 'decide', value: 'Cut over' }, { validateStatus: () => true });
    expect(theirs.status).toBe(404);
    expect(workflows.signal).toHaveBeenCalledTimes(1);

    await h.close();
  });

  it('signals an approval decision, carrying whether it stands for the rest of the run', async () => {
    const workflows = starter();
    const h: Harness = await harnessWith(workflows);
    await runOf(harnessDb!, 'run-1', TEST_USER.id);

    await axios.post(h.url('/api/engine/runs/run-1/approve'), { callId: 'c1', allowed: true, forRun: true });

    expect(workflows.signal).toHaveBeenCalledWith('run-1', 'approve', { callId: 'c1', allowed: true, forRun: true });

    await h.close();
  });

  it('refuses to approve a run that is not the person\'s', async () => {
    const workflows = starter();
    const h: Harness = await harnessWith(workflows);
    await runOf(harnessDb!, 'run-theirs', 'someone-else');

    await expect(axios.post(h.url('/api/engine/runs/run-theirs/approve'), { callId: 'c1', allowed: true })).rejects.toMatchObject({ response: { status: 404 } });
    expect(workflows.signal).not.toHaveBeenCalled();

    await h.close();
  });

  it('requires an explicit allow or deny on an approval', async () => {
    const h: Harness = await harnessWith(starter());

    await expect(axios.post(h.url('/api/engine/runs/run-1/approve'), { callId: 'c1' }))
      .rejects.toMatchObject({ response: { status: 400 } });

    await h.close();
  });

  it('lists work with whether it can start and what it is waiting on', async () => {
    seedTask({ id: 'first', status: 'running' });
    seedTask({ id: 'second', status: 'accepted', dependsOn: ['first'] });
    seedTask({ id: 'third', status: 'accepted' });

    const h: Harness = await harnessWith(starter());
    const res = await axios.get<ListedTask[]>(h.url('/api/engine/tasks'));

    const second = res.data.find((task) => task.id === 'second');
    const third = res.data.find((task) => task.id === 'third');

    expect(second).toMatchObject({ ready: false });
    expect(second?.waitingOn).toEqual([{ id: 'first', title: 'first', status: 'running' }]);
    expect(third).toMatchObject({ ready: true, waitingOn: [] });

    await h.close();
  });

  it('filters work by status', async () => {
    seedTask({ id: 'a', status: 'proposed' });
    seedTask({ id: 'b', status: 'done' });

    const h: Harness = await harnessWith(starter());
    const res = await axios.get<ListedTask[]>(h.url('/api/engine/tasks?status=proposed'));

    expect(res.data.map((task) => task.id)).toEqual(['a']);

    await h.close();
  });

  it('accepts proposed work so a run can pick it up', async () => {
    seedTask({ id: 'a', status: 'proposed' });

    const h: Harness = await harnessWith(starter());
    const res = await axios.post<Task>(h.url('/api/engine/tasks/a/accept'), {});

    expect(res.data.status).toBe('accepted');
    expect(tasks[0]?.status).toBe('accepted');

    await h.close();
  });

  it('drops work without pretending it happened', async () => {
    seedTask({ id: 'a', status: 'proposed' });

    const h: Harness = await harnessWith(starter());
    await axios.post(h.url('/api/engine/tasks/a/drop'), {});

    expect(tasks[0]?.status).toBe('dropped');

    await h.close();
  });

  it('says which task is missing', async () => {
    const h: Harness = await harnessWith(starter());

    await expect(axios.post(h.url('/api/engine/tasks/ghost/accept'), {}))
      .rejects.toMatchObject({ response: { status: 404 } });

    await h.close();
  });

  it('never shows one person another person\'s work', async () => {
    seedTask({ id: 'mine' });
    tasks.push({
      id: 'theirs', ownerId: 'someone-else', title: 'Not yours', doneMeans: 'x',
      dependsOn: [], status: 'proposed', runs: [], createdAt: 'now', updatedAt: 'now',
    });

    const h: Harness = await harnessWith(starter());
    const res = await axios.get<ListedTask[]>(h.url('/api/engine/tasks'));

    expect(res.data.map((task) => task.id)).toEqual(['mine']);

    await h.close();
  });

  it('cancels a run, only the person\'s own, saying who stopped it', async () => {
    const workflows = starter();
    const h: Harness = await harnessWith(workflows);
    await runOf(harnessDb!, 'run-1', TEST_USER.id);
    await runOf(harnessDb!, 'run-theirs', 'someone-else');

    await axios.post(h.url('/api/engine/runs/run-1/cancel'), {});

    expect(workflows.signal).toHaveBeenCalledWith('run-1', 'cancelRun', { by: TEST_USER.email });
    expect((await axios.post(h.url('/api/engine/runs/run-theirs/cancel'), {}, { validateStatus: () => true })).status).toBe(404);
    expect(workflows.signal).toHaveBeenCalledTimes(1);

    await h.close();
  });

  it('starts a run with modelId and passes it to workflow ticket', async () => {
    const workflows = starter();
    const h: Harness = await harnessWith(workflows);

    const res = await axios.post(h.url('/api/engine/runs'), {
      agent: 'executor',
      message: 'test command',
      modelId: 'test-model-123',
    });

    expect(res.status).toBe(201);
    expect(workflows.start).toHaveBeenCalledWith('AgentRunWorkflow', objectWith({
      args: [objectWith({
        ticket: objectWith({
          modelId: 'test-model-123',
        }),
      })],
    }));

    await h.close();
  });

  it('carries how far a chat\'s model reaches onto the ticket, and drops a reach it does not know', async () => {
    const workflows = starter();
    const h: Harness = await harnessWith(workflows);

    await axios.post(h.url('/api/engine/runs'), { agent: 'executor', message: 'one', modelId: 'test-model-123', modelReach: 'chat' });
    await axios.post(h.url('/api/engine/runs'), { agent: 'executor', message: 'two', modelId: 'test-model-123', modelReach: 'everyone' });

    const tickets = workflows.start.mock.calls.map(([, options]) => (options as { args: [{ ticket: Record<string, unknown> }] }).args[0].ticket);
    expect(tickets[0]).toMatchObject({ modelReach: 'chat' });
    expect(tickets[1]).not.toHaveProperty('modelReach');

    await h.close();
  });

  it('turns a temperature into sampling for both kinds of turn, and refuses one out of range', async () => {
    const workflows = starter();
    const h: Harness = await harnessWith(workflows);

    const started = await axios.post(h.url('/api/engine/runs'), {
      agent: 'executor',
      message: 'test command',
      temperature: 0.4,
    });
    expect(started.status).toBe(201);
    expect(workflows.start).toHaveBeenCalledWith('AgentRunWorkflow', objectWith({
      args: [objectWith({
        ticket: objectWith({
          sampling: { toolTurn: { temperature: 0.4 }, conversation: { temperature: 0.4 } },
        }),
      })],
    }));

    const refused = await axios.post(h.url('/api/engine/runs'), {
      agent: 'executor',
      message: 'test command',
      temperature: 5,
    }, { validateStatus: () => true });
    expect(refused.status).toBe(400);

    await h.close();
  });

});
