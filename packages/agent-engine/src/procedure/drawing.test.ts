import { describe, expect, it } from 'vitest';
import { definitionFor } from './definition.js';
import { drawingOf, SHAPING_SETTINGS, withoutWording } from './drawing.js';
import type { HostOperation } from './host-operations.js';
import { BUILT_IN_DEFINITIONS, builtInCatalogue } from './nodes/index.js';
import type { GroupDefinition, PlacedNode, Procedure } from './schema.js';

const node = (id: string, kind: string, settings: Record<string, unknown> = {}, over: Partial<PlacedNode> = {}): PlacedNode => ({ id, kind, settings, position: { x: 1, y: 2 }, ...over });
const body = (nodes: PlacedNode[]) => ({ start: nodes[0]!.id, nodes, wires: [], flow: [] });
const group = (id: string, nodes: PlacedNode[]): GroupDefinition => ({ id, title: id, describe: `does ${id}`, inputs: [], outputs: [], exits: [], ...body(nodes) });
const operation = (name: string): HostOperation => ({ name, title: name, group: 'g', describe: name, inputs: [], outputs: [{ name: 'made', type: 'text', describe: 'made' }], exits: [{ name: 'ok', describe: 'ok' }], settings: { type: 'object', properties: {} }, summary: 'does {{ what }}', idempotent: true });

const procedure: Procedure = {
  schema: 2, id: 'write', version: '3', name: 'Write', describe: 'Writes it', budget: {},
  ...body([
    node('say', 'text', { text: 'the owner\'s own prompt' }, { notes: 'why it is worded so', label: 'Say it' }),
    node('open', 'host-op', { operation: 'files.open', path: '/home/owner/secret' }),
    node('twice', 'group', {}, { group: 'own' }),
    node('work', 'run-code', { code: 'return { total: 1 }', inputs: [], outputs: [{ name: 'total', type: 'json', describe: 'the total' }] }),
  ]),
  groups: [group('own', [node('deep', 'group', {}, { group: 'shared' })])],
};
const vocabulary = {
  operations: [operation('files.open'), operation('files.close'), operation('mail.send')],
  groups: [group('shared', [node('close', 'host-op', { operation: 'files.close' })]), group('unused', [node('send', 'host-op', { operation: 'mail.send' })])],
};

describe('what draws one procedure', () => {
  it('is its steps with only the operations and shared groups it uses, those inside its groups too', () => {
    const drawing = drawingOf(procedure, vocabulary);
    expect(drawing.procedure).toEqual(procedure);
    expect(drawing.operations.map((one) => one.name)).toEqual(['files.open', 'files.close']);
    expect(drawing.groups.map((one) => one.id)).toEqual(['shared']);
    expect(drawing.withheld).toBe(false);
  });

  it('leaves a group the procedure carries itself to the procedure', () => {
    const drawing = drawingOf(procedure, { ...vocabulary, groups: [group('own', [node('other', 'text')]), ...vocabulary.groups] });
    expect(drawing.groups.map((one) => one.id)).toEqual(['shared']);
  });

  it('without its wording keeps every step where it is with its sockets, and none of what the owner wrote in it', () => {
    const drawing = withoutWording(drawingOf(procedure, vocabulary));
    expect(drawing.withheld).toBe(true);
    expect(JSON.stringify(drawing)).not.toMatch(/own prompt|worded so|secret|return \{/);
    expect(drawing.procedure.nodes.map(({ id, kind, label, position }) => [id, kind, label, position.x])).toEqual([['say', 'text', 'Say it', 1], ['open', 'host-op', undefined, 1], ['twice', 'group', undefined, 1], ['work', 'run-code', undefined, 1]]);
    expect(drawing.procedure.nodes[1]!.settings).toEqual({ operation: 'files.open' });
    expect(drawing.groups[0]!.nodes[0]!.settings).toEqual({ operation: 'files.close' });
    const catalogue = builtInCatalogue(drawing.operations);
    expect(definitionFor(catalogue, drawing.procedure.nodes[1]!)!.outputs.map((socket) => socket.name)).toEqual(['made']);
    expect(definitionFor(catalogue, drawing.procedure.nodes[3]!)!.outputs.map((socket) => socket.name)).toContain('total');
  });

  it('knows which settings shape every kind of step whose sockets come from its settings', () => {
    const shaped = [...BUILT_IN_DEFINITIONS, builtInCatalogue([operation('files.open')]).get('host-op')!].filter((definition) => definition.sockets ?? definition.resolve);
    expect([...new Set(shaped.map((definition) => definition.kind))].sort()).toEqual(Object.keys(SHAPING_SETTINGS).sort());
  });
});
