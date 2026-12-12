import { describe, expect, it } from 'vitest';
import { HELP, SAVE, SAVE_CALLS_HELP, STORE, STORE_INSERTS, unit } from './code-fixture.js';
import type { Graph } from './graph.js';
import { judgeWith, NO_EVIDENCE, type Evidence } from './judging.js';

const graph: Graph = {
  units: {
    save: unit('save', SAVE, 'save'),
    help: unit('help', HELP, 'help'),
    store: unit('store', STORE, 'store'),
    other: unit('other', SAVE, 'other', { line: 9 }),
  },
  edges: [SAVE_CALLS_HELP, STORE_INSERTS],
  unresolved: [], unmatched: [], records: [],
};
const evidence: Evidence = {
  ...NO_EVIDENCE,
  runs: [
    { test: 'save.component.test.ts', layer: 'component', units: ['save', 'help'], links: [`${SAVE}:2`] },
    { test: 'store.container.test.ts', layer: 'container', units: ['store'], links: [`${STORE}:5`] },
  ],
  churn: { [SAVE]: 3 },
};

describe('one judging, for the repository and for named functions', () => {
  it('judges a named function and its calls exactly as the repository judge does, refusing only what was named', () => {
    const repository = judgeWith(graph, evidence, { lines: { changed: [SAVE] } });
    const named = judgeWith(graph, evidence, { units: ['save'] });

    expect(named.judged.functions).toEqual(repository.judged.functions);
    expect(named.judged.links).toEqual(repository.judged.links);
    expect(named.weights).toEqual(repository.weights);
    expect(repository.judged.blocking.map((blocked) => blocked.id)).toEqual(['other', 'save']);
    expect(named.judged.blocking.map((blocked) => [blocked.id, blocked.reason])).toEqual([['save', 'runs only at component; its logic needs a unit test']]);
  });

  it('proves a call into a service only at the layer where it is real, and lets the adapter through at that layer', () => {
    const named = judgeWith(graph, evidence, { units: ['store'] });

    expect(named.judged.links.find((link) => link.id === `${STORE}:5`)).toMatchObject({ provenAt: ['container'], provenBy: ['store.container.test.ts'] });
    expect(named.judged.blocking).toEqual([]);
  });
});
