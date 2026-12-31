import { describe, expect, it } from 'vitest';
import type { Persona } from '@koala/agent-engine';
import { RESEARCH_V2 } from '@koala/agent-engine/procedure';
import { contentNameOf } from '../../platform/lib/canonical.js';
import { agentContents, agentRecordOf, numberOf, procedureContents } from './definition-versions.js';

const agent: Persona = {
  slug: 'helper', name: 'Helper', description: 'Helps', version: '3', prompt: 'Help.', guidance: '', returns: 'help', failures: [], procedure: 'chat',
  tools: ['b', 'a'], servers: ['github'], agents: ['z', 'y'], environment: {}, budget: { maxRounds: 3 },
};

describe('what a procedure\'s name is made from', () => {
  it('is everything the procedure says but its number and its owner, so the same procedure has one name whoever keeps it', () => {
    const name = contentNameOf(procedureContents(RESEARCH_V2));
    expect(contentNameOf(procedureContents({ ...RESEARCH_V2, version: '9', ownerId: 'ann' }))).toBe(name);
    expect(contentNameOf(procedureContents({ ...RESEARCH_V2, name: 'Another' }))).not.toBe(name);
    expect(contentNameOf(procedureContents({ ...RESEARCH_V2, nodes: RESEARCH_V2.nodes.map((node, at) => (at ? node : { ...node, position: { x: 1, y: 999 } })) }))).not.toBe(name);
  });
});

describe('what an agent\'s name is made from', () => {
  it('is its definition with the tools, MCP servers and hand-offs it holds, in any order', () => {
    const name = contentNameOf(agentContents(agent));
    expect(contentNameOf(agentContents({ ...agent, tools: ['a', 'b'], agents: ['y', 'z'], version: '4', ownerId: 'ann' }))).toBe(name);
    for (const changed of [{ prompt: 'Help more.' }, { tools: ['a'] }, { servers: [] }, { agents: ['y'] }, { budget: { maxRounds: 4 } }, { procedure: 'research' }]) {
      expect(contentNameOf(agentContents({ ...agent, ...changed })), JSON.stringify(changed)).not.toBe(name);
    }
  });

  it('leaves out a setting nobody made, so an agent read back from the database keeps the name it was saved under', () => {
    const unset = { ...agent, guidance: undefined, model: undefined } as unknown as Persona;
    expect(Object.keys(agentRecordOf(unset))).not.toEqual(expect.arrayContaining(['guidance']));
    expect(Object.keys(agentContents(unset))).not.toEqual(expect.arrayContaining(['model']));
  });

  it('never takes in what the page works out about an agent, which changes when nothing in the agent did', () => {
    const shown = { ...agent, mine: true, recallsMemories: true, usedBy: [{ kind: 'agent' }], toolSources: [], image: { state: 'ready' }, needs: ['node'], needsFrom: [{ name: 'node' }] } as unknown as Persona;
    expect(agentContents(shown)).toEqual(agentContents(agent));
  });

  it('names an agent holding no server or hand-off the same whether the list is empty or left out', () => {
    const { servers: _servers, agents: _agents, ...without } = agent;
    expect(agentContents(without)).toEqual(agentContents({ ...agent, servers: [], agents: [] }));
  });
});

describe('the number a definition carries', () => {
  it('is a whole number, and one that is not counts as none', () => {
    expect([numberOf('5'), numberOf('v2'), numberOf(''), numberOf(undefined), numberOf('1.5')]).toEqual([5, 0, 0, 0, 0]);
  });
});
