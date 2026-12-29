import { describe, expect, it } from 'vitest';
import { createEngineActivities } from './activities.js';
import { createAgentRegistry } from '../registries/registry.js';
import { OwnersMachines, type MachineAgent } from '../../machines/index.js';
import { runVersionsFor } from '../../engine/services/DefinitionVersions.js';
import { memoryDatabase } from '../../platform/testing/memory-database.js';

const ANTIGRAVITY: MachineAgent = { id: 'antigravity', title: 'Antigravity', state: 'ready', source: 'found' };
const DEVICES = [
  { id: 'd1', ownerId: 'user-1', name: 'laptop', agents: [ANTIGRAVITY] },
  { id: 'd2', ownerId: 'user-2', name: 'their desk', agents: [ANTIGRAVITY] },
  { id: 'd3', ownerId: 'user-1', name: 'lab', agents: [{ ...ANTIGRAVITY, state: 'checking' as const }] },
];
const db = memoryDatabase();
for (const device of DEVICES) await db.machines.saveLocalAgentDevice({ ...device, rootDir: '/home/someone', createdAt: '2026-12-01T00:00:00.000Z' });

const versions = runVersionsFor(db.engine);
const resolveAgent = () => createEngineActivities({ registry: createAgentRegistry(), versions, machineProblem: new OwnersMachines(db.machines).problem } as never).EngineResolveAgentActivity;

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
