import { groupLibrary } from './groups.js';
import { HOST_OP_KIND, type HostOperation } from './host-operations.js';
import { CODE_KIND, RUN_CODE_KIND } from './nodes/code.js';
import type { GroupDefinition, PlacedNode, Procedure } from './schema.js';

export interface ProcedureDrawing {
  procedure: Procedure;
  operations: HostOperation[];
  groups: GroupDefinition[];
  withheld: boolean;
}

export const SHAPING_SETTINGS: Readonly<Record<string, readonly string[]>> = {
  [HOST_OP_KIND]: ['operation'],
  [CODE_KIND]: ['inputs', 'outputs'],
  [RUN_CODE_KIND]: ['inputs', 'outputs'],
};

export function drawingOf(procedure: Procedure, vocabulary: { operations: readonly HostOperation[]; groups: readonly GroupDefinition[] }): ProcedureDrawing {
  const library = groupLibrary(procedure, vocabulary.groups);
  const own = new Set(procedure.groups.map((group) => group.id));
  const used = new Map<string, GroupDefinition>();
  const operations = new Set<unknown>();
  const visit = (nodes: readonly PlacedNode[]): void => {
    for (const node of nodes) {
      if (node.kind === HOST_OP_KIND) operations.add(node.settings.operation);
      const group = node.group === undefined || used.has(node.group) ? undefined : library.get(node.group);
      if (!group) continue;
      used.set(group.id, group);
      visit(group.nodes);
    }
  };
  visit(procedure.nodes);
  return {
    procedure,
    operations: vocabulary.operations.filter((operation) => operations.has(operation.name)),
    groups: [...used.values()].filter((group) => !own.has(group.id)),
    withheld: false,
  };
}

const shapeOnly = ({ notes: _notes, ...node }: PlacedNode): PlacedNode => ({
  ...node,
  settings: Object.fromEntries((SHAPING_SETTINGS[node.kind] ?? []).filter((name) => name in node.settings).map((name) => [name, node.settings[name]])),
});

const groupShape = (group: GroupDefinition): GroupDefinition => ({ ...group, nodes: group.nodes.map(shapeOnly) });

export const withoutWording = (drawing: ProcedureDrawing): ProcedureDrawing => ({
  ...drawing,
  procedure: { ...drawing.procedure, nodes: drawing.procedure.nodes.map(shapeOnly), groups: drawing.procedure.groups.map(groupShape) },
  groups: drawing.groups.map(groupShape),
  withheld: true,
});
