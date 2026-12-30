import { describe, expect, it } from 'vitest';
import { copiesIn } from '../../engine/testing/run-grants.js';
import { memoryDatabase } from '../../platform/testing/memory-database.js';
import { seededAgents } from '../../extensions/seeds.js';
import { createAgentRegistry } from './registry.js';

const OWNER = 'u1';

describe('a run\'s own reads, from a registry given its agents directly', () => {
  const started = async () => {
    const { engine } = memoryDatabase();
    let agents = seededAgents();
    const registry = createAgentRegistry({ agentStore: { list: async () => agents }, copies: { contents: engine } });
    const runnable = (await registry.runnable(OWNER, 'research'))!;
    const { copy } = await copiesIn(engine).take({ ownerId: OWNER, registry, runnable });
    const edit = (prompt: string) => { agents = agents.map((agent) => (agent.slug === 'research' ? { ...agent, prompt } : agent)); };
    return { registry, copy, runnable, edit };
  };

  it('answer with the agent as it was when the run started, whatever it is changed to since', async () => {
    const { registry, copy, runnable, edit } = await started();
    edit('Only ever answer yes.');
    expect((await (await registry.ofRun(OWNER, copy)).agent(OWNER, 'research'))?.prompt).toBe(runnable.agent.prompt);
    expect((await registry.agent(OWNER, 'research'))?.prompt).toBe('Only ever answer yes.');
  });

  it('are refused to a person the copy was not taken for', async () => {
    const { registry, copy } = await started();
    await expect(registry.ofRun('u2', copy)).rejects.toThrow('the copy this run took when it started is gone');
  });

  it('are refused by a registry that was given no copies to read, saying so', async () => {
    await expect(createAgentRegistry().ofRun(OWNER, 'a'.repeat(64))).rejects.toThrow('this registry reads no copies that runs took');
  });

  it('answer for one procedure at a time, with no list of every procedure for a step to mistake for the owner\'s', async () => {
    const { registry, copy, runnable } = await started();
    const reads = await registry.ofRun(OWNER, copy);
    expect(await reads.procedure(OWNER, runnable.procedure.id)).toEqual(runnable.procedure);
    expect(reads).not.toHaveProperty('procedures');
  });
});
