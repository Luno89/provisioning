import { describe, expect, it } from 'vitest';
import type { PlacedNode, Procedure } from './schema.js';
import { EXAMPLE_PROCEDURE } from './source.js';
import { definitionText, whatChanged } from './what-changed.js';

const step = (id: string, over: Partial<PlacedNode> = {}): PlacedNode => ({ id, kind: 'text', settings: { text: 'hi' }, position: { x: 0, y: 0 }, ...over });
const base: Procedure = {
  schema: 2, id: 'greeter', version: '1', name: 'Greeter', describe: 'Greets', budget: { maxRounds: 5 }, start: 'a', groups: [],
  nodes: [step('a'), step('b', { label: 'Say it' })],
  wires: [{ from: { node: 'a', socket: 'text' }, to: { node: 'b', socket: 'text' } }],
  flow: [{ from: 'a', exit: 'done', to: 'b' }],
};
const changes = (over: Partial<Procedure>) => whatChanged('procedure', { ...base }, { ...base, ...over });

describe('what changed in a procedure, in words', () => {
  it('says nothing when nothing did', () => {
    expect(whatChanged('procedure', { ...EXAMPLE_PROCEDURE }, structuredClone({ ...EXAMPLE_PROCEDURE }))).toEqual([]);
  });

  it('says it is new when there was nothing before', () => {
    expect(whatChanged('procedure', undefined, { ...base })).toEqual(['It is new']);
  });

  it('names the steps added and taken away, by the name a person gave them', () => {
    expect(changes({ nodes: [step('a'), step('c', { label: 'Ask' })] })).toEqual(['Added the step "Ask"', 'Removed the step "Say it"']);
  });

  it('names a step whose settings changed and which settings, its new name, and what it now runs', () => {
    expect(changes({ nodes: [step('a', { settings: { text: 'hello', loud: true } }), step('b', { label: 'Shout it' })] })).toEqual(['Changed "a": loud, text', 'Renamed the step "Say it" to "Shout it"']);
    const uses = (group: string) => [step('a', { kind: 'group', group }), step('b')];
    expect(whatChanged('procedure', { ...base, nodes: uses('loud.shout@1') }, { ...base, nodes: uses('loud.shout@2') })).toEqual(['"a" now runs loud.shout@2, and ran loud.shout@1']);
    expect(changes({ nodes: [step('a', { notes: 'why' }), step('b', { label: 'Say it' })] })).toEqual(['Changed the notes on "a"']);
  });

  it('says how many steps were only moved about, since nothing it does changed', () => {
    expect(changes({ nodes: [step('a', { position: { x: 9, y: 9 } }), step('b', { label: 'Say it', position: { x: 1, y: 1 } })] })).toEqual(['Moved 2 steps about']);
  });

  it('says a limit was set, changed or taken away, the name, the purpose and where it starts', () => {
    expect(changes({ budget: { maxToolCalls: 3 }, name: 'Hello', describe: 'Says hello', start: 'b' })).toEqual([
      'The name went from "Greeter" to "Hello"', 'Rewrote what it is for', 'The most rounds no longer has a limit', 'The most tool calls is now 3', 'It starts at "Say it" instead of "a"',
    ]);
    expect(changes({ budget: { maxRounds: 9 } })).toEqual(['The most rounds went from 5 to 9']);
  });

  it('says which wires and which ways out changed, and which groups', () => {
    expect(changes({ wires: [], flow: [{ from: 'a', exit: 'done', to: 'a' }], groups: [{ id: 'g', title: 'Mine' } as never] })).toEqual(['Removed 1 wire', '"a" leads somewhere else', 'Added the group "Mine"']);
    expect(whatChanged('procedure', { ...base, groups: [{ id: 'g', title: 'Mine' } as never] }, { ...base, groups: [{ id: 'g', title: 'Mine', describe: 'x' } as never] })).toEqual(['Changed the group "Mine"']);
  });

  it('names anything else that changed rather than leaving it out', () => {
    expect(whatChanged('procedure', { ...base }, { ...base, cleanup: 'b', later: 1 } as never)).toEqual(['Changed cleanup, later']);
  });
});

const agent = { slug: 'helper', name: 'Helper', description: 'Helps', prompt: 'One\nTwo', guidance: '', returns: 'x', failures: [], procedure: 'chat', environment: {}, tools: ['a', 'b'], servers: [], agents: ['y'] };

describe('what changed in an agent, in words', () => {
  it('counts the lines of its prompt that came and went, and names the tools, servers and agents it gained and lost', () => {
    expect(whatChanged('agent', agent, { ...agent, prompt: 'One\nThree\nFour', tools: ['b', 'c'], servers: ['github'], agents: [] })).toEqual([
      'The prompt: 2 lines added, 1 line removed', 'Given the tool c', 'Lost the tool a', 'Given the MCP server github', 'No longer hands work to y',
    ]);
  });

  it('says the procedure it runs changed, and names the settings that did', () => {
    expect(whatChanged('agent', agent, { ...agent, procedure: 'research', name: 'Aide', model: { replyCeiling: 900 }, budget: { maxRounds: 2 }, concludeAfterMinutes: 3 })).toEqual([
      'The name went from "Helper" to "Aide"', 'Runs the procedure research, and ran chat', 'The most rounds is now 2', 'Changed the model settings, when a conversation concludes',
    ]);
  });
});

describe('a definition as lines', () => {
  it('writes an agent\'s prompt out line by line, so a change to one line shows as one', () => {
    const text = definitionText('agent', agent);
    expect(text).toContain('\nprompt:\n  One\n  Two\n');
    expect(text).toContain('\ntools:\n  a\n  b\n');
    expect(definitionText('agent', { ...agent, prompt: 'One\nTwo\nThree' }).split('\n').filter((line) => !text.split('\n').includes(line))).toEqual(['  Three']);
  });

  it('writes a procedure the same however its keys are ordered', () => {
    expect(definitionText('procedure', { b: 1, a: { d: 1, c: 2 } })).toBe(definitionText('procedure', { a: { c: 2, d: 1 }, b: 1 }));
  });
});
