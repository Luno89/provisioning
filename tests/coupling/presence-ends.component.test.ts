import { describe, expect, it } from 'vitest';
import { layerGraph } from './layer-graph.js';

const PRESENCE = 'apps/backend/src/projects/services/ProjectPresence.ts';

describe('who is here and who is typing, between a project\'s page and its Koala', () => {
  it('reaches Koala from the page and the message box, and comes back to the page and the people on the project', () => {
    const graph = layerGraph('ends');
    const file = (id: string) => graph.units[id]!.file;
    const joined = graph.edges.filter((edge) => edge.through === 'socket')
      .flatMap((edge) => edge.to.map((to) => [file(edge.from), file(to)]))
      .filter((ends) => ends.includes(PRESENCE))
      .map((ends) => ends.join(' → '));
    expect([...new Set(joined)].sort()).toEqual([
      `${PRESENCE} → apps/frontend/src/features/projects/hooks/useProjectMembers.ts`,
      `${PRESENCE} → apps/frontend/src/features/projects/hooks/useProjectPresence.ts`,
      `apps/frontend/src/features/engine/hooks/useSayTyping.ts → ${PRESENCE}`,
      `apps/frontend/src/features/projects/hooks/useProjectPresence.ts → ${PRESENCE}`,
    ]);
  });
});
