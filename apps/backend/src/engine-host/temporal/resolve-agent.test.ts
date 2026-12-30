import { describe, expect, it } from 'vitest';
import { createEngineActivities } from './activities.js';
import { createAgentRegistry } from '../registries/registry.js';
import { OwnersMachines, type MachineAgent } from '../../machines/index.js';
import { memoryDatabase } from '../../platform/testing/memory-database.js';
import { agentServiceOn, saveAgent } from '../../engine/testing/agent-service.js';
import { copiesIn, grantHeld, grantsHeldInMemory } from '../../engine/testing/run-grants.js';
import { createStoredAgentRegistry } from '../registries/registry.js';
import { directoryFromDatabase } from '../registries/agent-directory.js';
import { groveRunId, type RunTicket } from './contracts.js';

const ANTIGRAVITY: MachineAgent = { id: 'antigravity', title: 'Antigravity', state: 'ready', source: 'found' };
const DEVICES = [
  { id: 'd1', ownerId: 'user-1', name: 'laptop', agents: [ANTIGRAVITY] },
  { id: 'd2', ownerId: 'user-2', name: 'their desk', agents: [ANTIGRAVITY] },
  { id: 'd3', ownerId: 'user-1', name: 'lab', agents: [{ ...ANTIGRAVITY, state: 'checking' as const }] },
];
const db = memoryDatabase();
for (const device of DEVICES) await db.machines.saveLocalAgentDevice({ ...device, rootDir: '/home/someone', createdAt: '2026-12-01T00:00:00.000Z' });

const copies = copiesIn(db.engine);
const resolveAgent = () => createEngineActivities({ registry: createAgentRegistry(), copies,machineProblem: new OwnersMachines(db.machines).problem } as never).EngineResolveAgentActivity;

describe('an agent a machine is handed down to', () => {
  it('works on the machine in its own procedure when the procedure branches at Where It Runs', async () => {
    const resolved = await resolveAgent()({ ownerId: 'user-1', agentSlug: 'research', modelId: 'machine:d1:antigravity', handedDown: true });

    expect(resolved).toMatchObject({ found: true, machine: 'machine:d1:antigravity', inPlace: true });
    expect(resolved.procedure?.id).toBe('research');
  });

  it('keeps its own model and procedure when its procedure cannot work on a machine', async () => {
    const resolved = await resolveAgent()({ ownerId: 'user-1', agentSlug: 'delivery', modelId: 'machine:d1:antigravity', handedDown: true });

    expect(resolved).toMatchObject({ found: true });
    expect(resolved).not.toHaveProperty('machine');
    expect(resolved.procedure?.id).toBe('delivery');
  });

  it('still puts an agent picked for a machine itself there, whatever its procedure', async () => {
    const resolved = await resolveAgent()({ ownerId: 'user-1', agentSlug: 'delivery', modelId: 'machine:d1:antigravity' });

    expect(resolved).toMatchObject({ machine: 'machine:d1:antigravity' });
    expect(resolved.procedure?.id).toBe('external-agent-task');
  });

  it('says which contents of the procedure and the agent the run starts on, and keeps both to open later', async () => {
    const resolved = await resolveAgent()({ ownerId: 'user-1', agentSlug: 'research' });
    const kept = async (name: string | undefined) => (await db.engine.getDefinitionContents('user-1', name!))?.contents;

    expect(JSON.parse((await kept(resolved.contentNames?.procedure))!)).toMatchObject({ id: 'research' });
    expect(JSON.parse((await kept(resolved.contentNames?.agent))!)).toMatchObject({ slug: 'research' });
  });
});

describe('the copy a run under another run works from', () => {
  const handingOff = async (over: { runId?: string; treeModel?: () => Promise<{ modelId?: string }> } = {}) => {
    const own = memoryDatabase();
    const grants = grantsHeldInMemory();
    const agents = agentServiceOn(own);
    const save = async (slug: string, prompt: string) => saveAgent(agents, 'user-1', { ...(await agents.get('user-1', slug))!, prompt });
    await save('research', 'Look once.');
    const registry = createStoredAgentRegistry({ agents: directoryFromDatabase(own), procedures: { list: (ownerId) => own.engine.getProcedures(ownerId) }, copies: { contents: own.engine } });
    const theirs = copiesIn(own.engine);
    const runId = over.runId ?? 'run-1';
    const taken = await theirs.take({ ownerId: 'user-1', registry, runnable: (await registry.runnable('user-1', 'koala'))! });
    const from = { runId, depth: 0, ownerId: 'user-1', grantId: await grantHeld(grants, { runId }), agentSlug: 'koala', trigger: 'user' as const };
    const resolve = createEngineActivities({ registry, copies: theirs, grants, ...(over.treeModel ? { treeModel: over.treeModel } : {}) } as never).EngineResolveAgentActivity;
    const to = async (handedBy: RunTicket, agentSlug = 'research') => {
      const resolved = await resolve({ ownerId: 'user-1', agentSlug, turnId: handedBy.runId, handedBy, forRun: `${handedBy.runId}-${agentSlug}-1` });
      expect(await own.engine.getCopyOfRun('user-1', `${handedBy.runId}-${agentSlug}-1`)).toMatchObject({ copy: resolved.copy, agentSlug, procedureId: resolved.procedure?.id });
      const agent = await own.engine.getDefinitionContents('user-1', resolved.contentNames!.agent);
      return { copy: resolved.copy, prompt: (JSON.parse(agent!.contents) as { prompt: string }).prompt, tree: resolved.tree };
    };
    return { from, copy: taken.copy, save, to };
  };

  it('is the one the run that handed it work took, however the agent was edited since', async () => {
    const { from, copy, save, to } = await handingOff();
    await save('research', 'Look twice.');
    expect(await to({ ...from, copy })).toMatchObject({ copy, prompt: 'Look once.' });
  });

  it('is taken then when the run handing over took none, as a run already going when copies came does', async () => {
    const { from, save, to } = await handingOff();
    await save('research', 'Look twice.');
    const resolved = await to(from);
    expect(resolved).toMatchObject({ prompt: 'Look twice.' });
    expect(resolved.copy).toMatch(/^[0-9a-f]{64}$/);
  });

  it('is new for each story of a tree, whose own hand-offs then keep it and the model it was given', async () => {
    let model = 'first';
    const { from, copy, save, to } = await handingOff({ runId: groveRunId('tree-1', 'abc'), treeModel: async () => ({ modelId: model }) });
    await save('research', 'Look twice.');
    const story = await to({ ...from, copy }, 'planner');
    expect(story).toMatchObject({ tree: { modelId: 'first' } });
    expect(story.copy).not.toBe(copy);
    await save('research', 'Look three times.');
    model = 'second';
    expect(await to({ ...from, depth: 1, agentSlug: 'planner', copy: story.copy })).toEqual({ copy: story.copy, prompt: 'Look twice.', tree: { modelId: 'first' } });
  });
});

describe('a machine a run under another run is sent to', () => {
  it('goes to a machine whose agent is still being checked, where it waits for the check to end', async () => {
    const resolved = await resolveAgent()({ ownerId: 'user-1', agentSlug: 'delivery', modelId: 'machine:d3:antigravity' });

    expect(resolved).toMatchObject({ found: true, machine: 'machine:d3:antigravity' });
  });

  it('is refused when it is someone else\'s, however the run came to name it', async () => {
    await expect(resolveAgent()({ ownerId: 'user-1', agentSlug: 'delivery', modelId: 'machine:d2:antigravity' }))
      .rejects.toThrow(/cannot go to that machine: that machine is not one of yours/);
    await expect(resolveAgent()({ ownerId: 'user-1', agentSlug: 'research', modelId: 'machine:d2:antigravity', handedDown: true }))
      .rejects.toThrow(/not one of yours/);
  });

  it('is refused to a check\'s space, which owns no machine, so a check never drives the person\'s own', async () => {
    await expect(resolveAgent()({ ownerId: 'space-of-user-1', agentSlug: 'delivery', modelId: 'machine:d1:antigravity' }))
      .rejects.toThrow(/not one of yours/);
  });

  it('is refused by a worker that cannot tell whose a machine is', async () => {
    const blind = createEngineActivities({ registry: createAgentRegistry() } as never).EngineResolveAgentActivity;
    await expect(blind({ ownerId: 'user-1', agentSlug: 'delivery', modelId: 'machine:d1:antigravity' })).rejects.toThrow(/cannot reach people's machines/);
  });
});
