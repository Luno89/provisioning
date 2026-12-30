import { describe, it, expect, vi } from 'vitest';
import { createRunStarter, MachineUnavailableError } from './run-starter.js';
import type { ProcedureRunInput } from '../temporal/contracts.js';
import { PROCEDURE_SCHEMA, type GroupDefinition, type Procedure } from '@koala/agent-engine/procedure';
import { createAgentRegistry, createStoredAgentRegistry } from './registry.js';
import { directoryFromDatabase } from './agent-directory.js';
import { ENGINE_TOOL_SEEDS } from '../tools/engine-tool-seeds.js';
import type { Database } from '../../platform/lib/db-interface.js';
import { memoryDatabase } from '../../platform/testing/memory-database.js';
import { agentServiceOn, saveAgent } from '../../engine/testing/agent-service.js';
import { byPerson, procedureServiceOn } from '../../engine/testing/procedure-service.js';
import { copiesIn, grantsHeldInMemory, runsActingAsTheirOwner } from '../../engine/testing/run-grants.js';
import { asPerson, type Principal } from '../../platform/lib/permissions.js';

const turns = () => ({ open: vi.fn(async () => undefined), fail: vi.fn(async () => undefined) });

const startingWithGrants = () => {
  const grants = grantsHeldInMemory();
  const start = vi.fn(async (_type: string, _options: { args: unknown[] }) => ({ workflowId: 'x' }));
  return { grants, start, runs: createRunStarter({ ...runsActingAsTheirOwner(grants), registry: createAgentRegistry(), workflows: () => ({ start }) }) };
};

describe('the grant every run starts with', () => {
  it('is issued for whoever the run acts for and whoever started it, and the ticket names only the grant', async () => {
    const { grants, start, runs } = startingWithGrants();
    await runs.start({ ownerId: 'u1', agentSlug: 'koala', message: 'hello', startedBy: 'person' });
    const { ticket } = start.mock.calls[0]![1].args[0] as ProcedureRunInput;
    expect(ticket).not.toHaveProperty('principal');
    expect(await grants.grant(ticket.grantId)).toMatchObject({ runId: ticket.runId, principal: asPerson('u1'), startedBy: 'person', state: 'live' });
  });
});

describe('the versions a run says it used', () => {
  const started = async (db: Database, published: GroupDefinition[] = [], procedureId?: string) => {
    const start = vi.fn(async (_type: string, _options: { args: unknown[] }) => ({ workflowId: 'x' }));
    const registry = createStoredAgentRegistry({
      agents: directoryFromDatabase(db),
      procedures: { list: (ownerId) => db.engine.getProcedures(ownerId) },
      published: async () => published,
    });
    await createRunStarter({ ...runsActingAsTheirOwner(), copies: copiesIn(db.engine), registry, workflows: () => ({ start }) }).start({ ownerId: 'u1', agentSlug: 'research', message: 'look it up', startedBy: 'person', ...(procedureId ? { procedureId } : {}) });
    return (start.mock.calls[0]![1].args[0] as ProcedureRunInput);
  };

  it('are the ones saved, by the names their contents have, so each opens as exactly that version', async () => {
    const db = memoryDatabase();
    const agents = agentServiceOn(db);
    const saved = await saveAgent(agents, 'u1', { ...(await agents.get('u1', 'research'))!, prompt: 'Look twice.' });
    const procedures = procedureServiceOn(db, { known: async () => ({ tools: new Set(ENGINE_TOOL_SEEDS.map((tool) => tool.name)), agents: new Set(['research']) }) });
    const shown = (await procedures.get('u1', 'research'))!;
    const kept = await procedures.save('u1', 'research', { ...shown.procedure, name: 'My research' }, { by: byPerson('u1'), from: shown.contentName });
    expect(kept).toMatchObject({ saved: true });

    const { contentNames } = await started(db);

    expect(contentNames).toEqual({ procedure: kept.saved && kept.contentName, agent: saved.saved && saved.agent.contentName });
    expect(await procedures.version('u1', 'research', contentNames!.procedure)).toMatchObject({ version: { by: byPerson('u1') }, contents: { name: 'My research' } });
    expect(await agents.version('u1', 'research', contentNames!.agent)).toMatchObject({ contents: { prompt: 'Look twice.' } });
  });

  it('name a procedure as it was saved, though the run itself is given the published operations it steps through', async () => {
    const db = memoryDatabase();
    const published: GroupDefinition[] = [{
      id: 'loud.call@1', title: 'Call', describe: 'Calls mark_done.', inputs: [], outputs: [],
      exits: [{ name: 'done', describe: 'Called.', from: { node: 'call', exit: 'ok' } }],
      start: 'call', wires: [], flow: [],
      nodes: [{ id: 'call', kind: 'call-tool', settings: { tool: 'list_tasks', says: 'It lists the tasks.' }, position: { x: 0, y: 0 } }],
    }];
    const caller: Procedure = {
      schema: PROCEDURE_SCHEMA, id: 'caller', version: '1', name: 'Caller', describe: 'calls', budget: {}, start: 'step', groups: [],
      nodes: [
        { id: 'step', kind: 'group', group: 'loud.call@1', settings: {}, position: { x: 0, y: 0 } },
        { id: 'done', kind: 'finish', settings: { outcome: 'ok' }, position: { x: 260, y: 0 } },
      ],
      wires: [], flow: [{ from: 'step', exit: 'done', to: 'done' }],
    };
    const kept = await procedureServiceOn(db, { published: async () => published }).save('u1', 'caller', caller, { by: byPerson('u1') });
    expect(kept).toMatchObject({ saved: true, problems: [] });

    const input = await started(db, published, 'caller');

    expect(input.procedure.groups.map((group) => group.id)).toEqual(['loud.call@1']);
    expect(input.contentNames?.procedure).toBe(kept.saved && kept.contentName);
  });

  it('are in the copy the run takes with it, of which its ticket carries the name alone', async () => {
    const db = memoryDatabase();
    const { ticket, contentNames } = await started(db);

    expect(ticket.copy).toMatch(/^[0-9a-f]{64}$/);
    expect(await copiesIn(db.engine).used('u1', ticket.copy!, { agentSlug: 'research', procedureId: 'research' })).toMatchObject({
      agent: { id: 'research', name: contentNames!.agent }, procedure: { id: 'research', name: contentNames!.procedure },
    });
  });

  it('are known by the run from the moment it starts, before any of its steps ended', async () => {
    const db = memoryDatabase();
    const { ticket, procedure } = await started(db);
    expect(await copiesIn(db.engine).procedureOfRun('u1', ticket.runId)).toEqual(procedure);
  });

  it('give the run the built-in operations its procedure steps through, so an updated Koala changes none of them', async () => {
    const { procedure } = await started(memoryDatabase());
    expect(procedure.groups.map((group) => group.id)).toContain('model-turn');
  });

  it('open too when the run used what came with Koala, which nobody ever saved', async () => {
    const db = memoryDatabase();
    const { contentNames } = await started(db);

    expect(await db.engine.getDefinitionVersions('u1', 'procedure', 'research')).toEqual([]);
    expect(await procedureServiceOn(db).version('u1', 'research', contentNames!.procedure)).toMatchObject({ contents: { id: 'research' } });
    expect(await agentServiceOn(db).version('u1', 'research', contentNames!.agent)).toMatchObject({ contents: { slug: 'research' } });
  });
});

describe('starting a run that is a conversation turn', () => {
  it('opens the turn on the conversation before its run starts', async () => {
    const order: string[] = [];
    const t = turns();
    t.open.mockImplementation(async () => { order.push('open'); });
    const runs = createRunStarter({
      ...runsActingAsTheirOwner(),
      registry: createAgentRegistry(),
      workflows: () => ({ start: async () => { order.push('start'); return { workflowId: 'run-1' }; } }),
      newRunId: () => 'run-1',
      turns: t,
    });

    await runs.start({ ownerId: 'u1', agentSlug: 'koala', message: 'hello', startedBy: 'person', conversationId: 'c1', messageId: 'm-1' });

    expect(t.open).toHaveBeenCalledWith({ ownerId: 'u1', conversationId: 'c1', runId: 'run-1', message: 'hello', messageId: 'm-1' });
    expect(order).toEqual(['open', 'start']);
  });

  it('keeps a message\'s attachments on the person\'s message, and tells the run where each is', async () => {
    const start = vi.fn(async (_type: string, _options: { args: unknown[] }) => ({ workflowId: 'run-1' }));
    const t = turns();
    const runs = createRunStarter({ ...runsActingAsTheirOwner(), registry: createAgentRegistry(), workflows: () => ({ start }), newRunId: () => 'run-1', turns: t });
    const attachments = [{ fileId: 'f1', name: 'brief.pdf', type: 'application/pdf', project: { id: 'p1', name: 'Shop' } }];

    await runs.start({ ownerId: 'u1', agentSlug: 'koala', message: 'see this', startedBy: 'person', conversationId: 'c1', attachments });

    expect(t.open).toHaveBeenCalledWith({ ownerId: 'u1', conversationId: 'c1', runId: 'run-1', message: 'see this', attachments });
    const input = start.mock.calls[0]![1].args[0] as ProcedureRunInput;
    expect(input.inputs.message).toBe('see this\n\nAttached to this message (read each with read_stored_file, giving its file id as fileId):\n- brief.pdf (application/pdf), in the project Shop\'s files, file id f1');
  });

    it('hands the run the conversation its turn was opened in, whatever the inputs said', async () => {
    const start = vi.fn(async (_type: string, _options: { args: unknown[] }) => ({ workflowId: 'run-1' }));
    const runs = createRunStarter({ ...runsActingAsTheirOwner(), registry: createAgentRegistry(), workflows: () => ({ start }), newRunId: () => 'run-1', turns: turns() });

    await runs.start({ ownerId: 'u1', agentSlug: 'koala', message: 'hello', startedBy: 'person', conversationId: 'c1' });
    await runs.start({ ownerId: 'u1', agentSlug: 'koala', message: 'hello', startedBy: 'person', conversationId: 'c1', inputs: { conversationId: 'c2' } });

    expect(start.mock.calls.map(([, options]) => (options.args[0] as ProcedureRunInput).inputs.conversationId)).toEqual(['c1', 'c1']);
  });

  it('opens nothing for a run that does not save a conversation, or has none', async () => {
    const t = turns();
    const runs = createRunStarter({ ...runsActingAsTheirOwner(), registry: createAgentRegistry(), workflows: () => ({ start: async () => ({ workflowId: 'x' }) }), turns: t });

    await runs.start({ ownerId: 'u1', agentSlug: 'research', message: 'look it up', startedBy: 'person', conversationId: 'c1' });
    await runs.start({ ownerId: 'u1', agentSlug: 'koala', message: 'hello', startedBy: 'person' });

    expect(t.open).not.toHaveBeenCalled();
  });

  it('closes the turn with why when its run cannot start', async () => {
    const t = turns();
    const runs = createRunStarter({
      ...runsActingAsTheirOwner(),
      registry: createAgentRegistry(),
      workflows: () => ({ start: async () => { throw new Error('Temporal is down'); } }),
      newRunId: () => 'run-1',
      turns: t,
    });

    await expect(runs.start({ ownerId: 'u1', agentSlug: 'koala', message: 'hello', startedBy: 'person', conversationId: 'c1' })).rejects.toThrow('Temporal is down');
    expect(t.fail).toHaveBeenCalledWith({ ownerId: 'u1', conversationId: 'c1', runId: 'run-1' }, 'the run could not start: Temporal is down');
  });
});


describe('a run a collaborator asks for in a project\'s channel', () => {
  it('works on the owner\'s data as the collaborator: their grant, kept to the project, the turn written by them', async () => {
    const grants = grantsHeldInMemory();
    const t = turns();
    const start = vi.fn(async (_type: string, _options: { args: unknown[]; owner: string; project?: string | undefined }) => ({ workflowId: 'x' }));
    const runs = createRunStarter({ ...runsActingAsTheirOwner(grants), registry: createAgentRegistry(), workflows: () => ({ start }), newRunId: () => 'run-1', turns: t });
    const bo: Principal = { kind: 'person', id: 'bo', claims: [{ role: 'person' }, { role: 'collaborator', project: 'p1' }] };

    await runs.start({ ownerId: 'ann', agentSlug: 'koala', message: 'what is left?', startedBy: 'person', conversationId: 'channel-p1', asker: bo, projectId: 'p1', messageId: 'm-1' });

    const { ticket } = start.mock.calls[0]![1].args[0] as ProcedureRunInput;
    expect(ticket).toMatchObject({ ownerId: 'ann', projectId: 'p1', keptTo: 'p1' });
    expect(start.mock.calls[0]![1]).toMatchObject({ owner: 'ann', project: 'p1' });
    expect(await grants.grant(ticket.grantId)).toMatchObject({ ownerId: 'ann', principal: bo, startedBy: 'person', scope: { projectId: 'p1' } });
    expect(t.open).toHaveBeenCalledWith({ ownerId: 'ann', conversationId: 'channel-p1', runId: 'run-1', message: 'what is left?', messageId: 'm-1', askedBy: 'bo' });
  });

  it('is told of the conversation\'s subject as the one who asked may hear it, and as its owner when the owner asks', async () => {
    const binding = vi.fn(async (_ownerId: string, _conversationId: string, _asker?: Principal) => ({ given: { projectId: 'p1', project: 'Project "shop" (p1).' }, aboutBuilds: false }));
    const start = vi.fn(async (_type: string, _options: { args: unknown[] }) => ({ workflowId: 'x' }));
    const runs = createRunStarter({ ...runsActingAsTheirOwner(), registry: createAgentRegistry(), workflows: () => ({ start }), turns: turns(), binding });
    const bo: Principal = { kind: 'person', id: 'bo', claims: [{ role: 'person' }, { role: 'collaborator', project: 'p1', as: 'reviewer' }] };

    await runs.start({ ownerId: 'ann', agentSlug: 'koala', message: 'how did the build go?', startedBy: 'person', conversationId: 'channel-p1', asker: bo, projectId: 'p1' });
    await runs.start({ ownerId: 'ann', agentSlug: 'koala', message: 'how did the build go?', startedBy: 'person', conversationId: 'channel-p1' });

    expect(binding.mock.calls.map((call) => call[2]?.id)).toEqual(['bo', 'ann']);
    expect(binding.mock.calls[0]![2]).toBe(bo);
    expect((start.mock.calls[0]![1].args[0] as ProcedureRunInput).inputs).toMatchObject({ project: 'Project "shop" (p1).' });
  });
});

describe('a run told of a project\'s builds when it starts', () => {
  it('is known as about builds from its first moment, and one told of none is not', async () => {
    const { grants, start } = startingWithGrants();
    const started = async (aboutBuilds: boolean) => {
      const runs = createRunStarter({ ...runsActingAsTheirOwner(grants), registry: createAgentRegistry(), workflows: () => ({ start }), turns: turns(), binding: async () => ({ given: { projectId: 'p1' }, aboutBuilds }) });
      await runs.start({ ownerId: 'ann', agentSlug: 'koala', message: 'hello', startedBy: 'person', conversationId: 'channel-p1' });
      return grants.grant((start.mock.calls.at(-1)![1].args[0] as ProcedureRunInput).ticket.grantId);
    };
    expect(await started(true)).toMatchObject({ aboutBuilds: true });
    expect(await started(false)).not.toHaveProperty('aboutBuilds');
  });
});

describe('a memory keeper run over a conversation others talked in', () => {
  it('is kept to the project: the ticket says so, and its grant reaches only the project', async () => {
    const { grants, start, runs } = startingWithGrants();

    await runs.start({ ownerId: 'ann', agentSlug: 'koala', message: 'remember', startedBy: 'person', keptTo: 'p1' });

    const { ticket } = start.mock.calls[0]![1].args[0] as ProcedureRunInput;
    expect(ticket).toMatchObject({ keptTo: 'p1', projectId: 'p1' });
    expect(await grants.grant(ticket.grantId)).toMatchObject({ principal: asPerson('ann'), scope: { projectId: 'p1' } });
  });

  it('holds on its grant which part of which conversation it was handed, and is not a turn of that conversation', async () => {
    const { grants, start, runs } = startingWithGrants();
    const remembers = { conversationId: 'c1', from: 2, through: 5, projectId: 'p1' };

    await runs.start({ ownerId: 'ann', agentSlug: 'koala', message: 'remember', startedBy: 'person', keptTo: 'p1', remembers });

    const { ticket } = start.mock.calls[0]![1].args[0] as ProcedureRunInput;
    expect(await grants.grant(ticket.grantId)).toMatchObject({ remembers, scope: { projectId: 'p1' } });
    expect((await grants.grant(ticket.grantId))!.scope).not.toHaveProperty('conversationId');
    expect(ticket).not.toHaveProperty('conversationId');
  });
});

describe('a run that works for a project', () => {
  it('names the project it works for when it starts, so deleting the project refuses and stops what the run still does', async () => {
    const start = vi.fn(async (_type: string, _options: { project?: string | undefined }) => ({ workflowId: 'x' }));
    const runs = createRunStarter({ ...runsActingAsTheirOwner(), registry: createAgentRegistry(), workflows: () => ({ start }), binding: async () => ({ given: { projectId: 'p3', treeId: 't3' }, aboutBuilds: false }) });

    await runs.start({ ownerId: 'u1', agentSlug: 'koala', message: 'grow', startedBy: 'person', projectId: 'p1', bound: { treeId: 't1' } });
    await runs.start({ ownerId: 'u1', agentSlug: 'koala', message: 'release', startedBy: 'person', bound: { projectId: 'p2' } });
    await runs.start({ ownerId: 'u1', agentSlug: 'koala', message: 'hello', startedBy: 'person', conversationId: 'c3' });
    await runs.start({ ownerId: 'u1', agentSlug: 'research', message: 'look it up', startedBy: 'person' });

    expect(start.mock.calls.map(([, options]) => options.project)).toEqual(['p1', 'p2', 'p3', undefined]);
  });
});

describe('a run whose workflow is kept for one run at a time', () => {
  it('starts under the workflow its run id belongs to, remembers the run id, its agent, conversation and what it is about, and is reached through that workflow', async () => {
    const start = vi.fn(async (_type: string, options: { workflowId: string }) => ({ workflowId: options.workflowId }));
    const signal = vi.fn(async () => undefined);
    const runs = createRunStarter({ ...runsActingAsTheirOwner(), registry: createAgentRegistry(), workflows: () => ({ start, signal }) });

    await runs.start({ ownerId: 'u1', agentSlug: 'koala', message: 'grow', startedBy: 'person', runId: 'grove-run-t1~k2x9', conversationId: 'c1', about: 'the tree "Shop"' });
    expect(start).toHaveBeenCalledWith('AgentRunWorkflow', expect.objectContaining({ workflowId: 'grove-run-t1', memo: { runId: 'grove-run-t1~k2x9', agent: 'koala', conversation: 'c1', about: 'the tree "Shop"' } }));

    await runs.cancel('grove-run-t1~k2x9');
    await runs.cancel('grove-run-t1~k2x9-grove-leaf-1');
    expect(signal.mock.calls.map((call) => (call as unknown[])[0])).toEqual(['grove-run-t1', 'grove-run-t1~k2x9-grove-leaf-1']);
  });
});

describe('a run sent to an agent on the person\'s machine', () => {
  const started = () => {
    const runs: { args: unknown[] }[] = [];
    return { runs, start: async (_type: string, options: { args: unknown[] }) => { runs.push(options); return { workflowId: 'x' }; } };
  };

  it('runs a chat turn through the chat procedure on that machine, after checking the machine can answer', async () => {
    const { runs, start } = started();
    const asked: unknown[] = [];
    const starter = createRunStarter({ ...runsActingAsTheirOwner(), registry: createAgentRegistry(), workflows: () => ({ start }), machines: async (ownerId, choice) => { asked.push([ownerId, choice]); return undefined; } });

    const run = await starter.start({ ownerId: 'bo', agentSlug: 'koala', message: 'hi', startedBy: 'person', conversationId: 'c1', modelId: 'machine:d1:antigravity' });

    expect(run.loopId).toBe('external-agent-chat');
    expect(asked).toEqual([['bo', { deviceId: 'd1', agent: 'antigravity' }]]);
    expect((runs[0]!.args[0] as ProcedureRunInput).ticket.modelId).toBe('machine:d1:antigravity');
  });

  it('keeps an agent\'s own procedure when it hands its work to a machine, and hands anything else to the task procedure', async () => {
    const { start } = started();
    const starter = createRunStarter({ ...runsActingAsTheirOwner(), registry: createAgentRegistry(), workflows: () => ({ start }), machines: async () => undefined });
    expect((await starter.start({ ownerId: 'bo', agentSlug: 'executor', message: 'do it', startedBy: 'person', modelId: 'machine:d1:antigravity' })).loopId).toBe('do-one-task');
    expect((await starter.start({ ownerId: 'bo', agentSlug: 'memory-keeper', message: 'keep it', startedBy: 'person', modelId: 'machine:d1:antigravity' })).loopId).toBe('tool-rounds');
    expect((await starter.start({ ownerId: 'bo', agentSlug: 'koala', message: 'look into it', startedBy: 'person', modelId: 'machine:d1:antigravity' })).loopId).toBe('external-agent-task');
  });

  it('starts nothing when the machine cannot answer, and says why', async () => {
    const { runs, start } = started();
    const starter = createRunStarter({ ...runsActingAsTheirOwner(), registry: createAgentRegistry(), workflows: () => ({ start }), machines: async () => 'desk is not connected, so Antigravity cannot answer' });
    await expect(starter.start({ ownerId: 'bo', agentSlug: 'koala', message: 'hi', startedBy: 'person', conversationId: 'c1', modelId: 'machine:d1:antigravity' }))
      .rejects.toThrow(new MachineUnavailableError('desk is not connected, so Antigravity cannot answer'));
    expect(runs).toHaveLength(0);
  });
});

describe('which model a chat turn runs on', () => {
  const routedTo = (id: string) => ({ route: vi.fn(async (_ownerId: string, _modelId?: string | null, _endpointId?: string | null) => ({ provider: { id } })) });

  it('names the agent on the machine the account default sends the chat to', async () => {
    const models = routedTo('m-1');
    const starter = createRunStarter({ ...runsActingAsTheirOwner(), registry: createAgentRegistry({ accountDefault: async () => ({ modelId: 'machine:d1:agy:gemini-3' }) }), workflows: () => undefined, models });
    expect(await starter.chatModel('bo', 'koala')).toEqual({ modelId: 'machine:d1:agy:gemini-3' });
    expect(models.route).not.toHaveBeenCalled();
  });

  it('names the model the run is routed to for the model the person picked', async () => {
    const models = routedTo('m-2');
    const starter = createRunStarter({ ...runsActingAsTheirOwner(), registry: createAgentRegistry(), workflows: () => undefined, models });
    expect(await starter.chatModel('bo', 'koala', 'm-2')).toEqual({ modelId: 'm-2' });
    expect(models.route).toHaveBeenCalledWith('bo', 'm-2', undefined);
  });

  it('says why when nothing can run it', async () => {
    const starter = createRunStarter({ ...runsActingAsTheirOwner(), registry: createAgentRegistry(), workflows: () => undefined, models: { route: async () => { throw new Error('No models available.'); } } });
    expect(await starter.chatModel('bo', 'koala')).toEqual({ problem: 'No models available.' });
  });
});

describe('the grant a run starts with', () => {
  it('narrows to a project only where access stops there: a tree\'s run, never the owner\'s chat because it is bound to one', async () => {
    const start = async () => ({ workflowId: 'x' });
    const issued: { projectId?: string | undefined }[] = [];
    const grants = { issue: vi.fn(async (request: { projectId?: string | undefined }) => { issued.push(request); return { id: `g${issued.length}` }; }) };
    const binding = vi.fn(async () => ({ given: { projectId: 'p1', chat: 'the project channel' }, aboutBuilds: false }));
    const starter = createRunStarter({ ...runsActingAsTheirOwner(), registry: createAgentRegistry(), workflows: () => ({ start }), turns: turns(), binding, grants: grants as never });
    await starter.start({ ownerId: 'ann', agentSlug: 'koala', message: 'and the other project?', conversationId: 'channel-p1', startedBy: 'person' });
    await starter.start({ ownerId: 'ann', agentSlug: 'koala', message: 'Grow the tree.', projectId: 'p1', startedBy: 'person' });
    expect(issued.map((request) => request.projectId)).toEqual([undefined, 'p1']);
  });
});

describe('two processes starting the same run at once', () => {
  it('withdraws the grant of the start Temporal refused, so only the run that started holds one', async () => {
    const issued: string[] = [];
    const withdrawn: string[] = [];
    const grants = {
      issue: vi.fn(async () => { const id = `g${issued.length + 1}`; issued.push(id); return { id }; }),
      withdraw: vi.fn(async (id: string) => { withdrawn.push(id); }),
    };
    let release!: () => void;
    const bothIssued = new Promise<void>((resolve) => { release = resolve; });
    let waiting = 0;
    const tickets: (string | undefined)[] = [];
    const start = vi.fn(async (_type: string, options: { args: unknown[] }) => {
      waiting += 1;
      if (waiting === 2) release();
      await bothIssued;
      if (tickets.length > 0) throw new Error('Workflow execution already started');
      tickets.push((options.args[0] as ProcedureRunInput).ticket.grantId);
      return { workflowId: 'run-same' };
    });
    const first = createRunStarter({ ...runsActingAsTheirOwner(), registry: createAgentRegistry(), workflows: () => ({ start }), grants });
    const second = createRunStarter({ ...runsActingAsTheirOwner(), registry: createAgentRegistry(), workflows: () => ({ start }), grants });

    const [won, lost] = await Promise.allSettled([
      first.start({ ownerId: 'ann', agentSlug: 'research', message: 'look it up', startedBy: 'person', runId: 'run-same' }),
      second.start({ ownerId: 'ann', agentSlug: 'research', message: 'look it up', startedBy: 'person', runId: 'run-same' }),
    ]);

    expect(won.status).toBe('fulfilled');
    expect(lost.status).toBe('rejected');
    expect(issued).toEqual(['g1', 'g2']);
    expect(tickets).toEqual(['g1']);
    expect(withdrawn).toEqual(['g2']);
  });
});
