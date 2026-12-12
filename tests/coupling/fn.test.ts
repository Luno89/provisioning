import { describe, expect, it } from 'vitest';
import { HELP, SAVE, STORE, unit } from './code-fixture.js';
import type { Graph } from './graph.js';
import { functionsNamed } from './fn.js';

const graph: Graph = {
  units: {
    module: unit('module', SAVE, '(module)'),
    save: unit('save', SAVE, 'save', { line: 3 }),
    saveAll: unit('saveAll', SAVE, 'saveAll', { line: 9 }),
    keep: unit('keep', SAVE, 'keep', { line: 12 }),
    help: unit('help', HELP, 'help'),
    handOverOne: unit('handOverOne', STORE, 'handOver', { line: 4 }),
    handOverTwo: unit('handOverTwo', STORE, 'handOver', { line: 20 }),
    raw: unit('raw', STORE, 'Records.raw', { line: 30 }),
  },
  edges: [],
  unresolved: [], unmatched: [], records: [],
};

describe('the functions a person names to scan', () => {
  it('finds a function by its file and name, every one of that name in the file, and a method by its own name', () => {
    expect(functionsNamed(graph, [`${SAVE}#save`, `${STORE}#handOver`, `${STORE}#raw`])).toEqual({
      found: [
        { asked: `${SAVE}#save`, units: [graph.units.save] },
        { asked: `${STORE}#handOver`, units: [graph.units.handOverOne, graph.units.handOverTwo] },
        { asked: `${STORE}#raw`, units: [graph.units.raw] },
      ],
      missing: [],
    });
  });

  it('refuses a name the file does not hold, listing the file\'s functions nearest to it', () => {
    expect(functionsNamed(graph, [`${SAVE}#sav`])).toEqual({ found: [], missing: [{ asked: `${SAVE}#sav`, why: `${SAVE} holds no function sav`, near: [`${SAVE}#save`, `${SAVE}#saveAll`, `${SAVE}#keep`] }] });
  });

  it('names each near function once, however many share its name', () => {
    expect(functionsNamed(graph, [`${STORE}#handOvr`]).missing[0]!.near).toEqual([`${STORE}#handOver`, `${STORE}#Records.raw`]);
  });

  it('refuses a file the graph does not hold, listing where a function of that name is', () => {
    expect(functionsNamed(graph, ['apps/backend/src/projects/save.ts#help'])).toEqual({ found: [], missing: [{ asked: 'apps/backend/src/projects/save.ts#help', why: 'the code graph holds no file apps/backend/src/projects/save.ts', near: [`${HELP}#help`, SAVE] }] });
  });

  it('refuses what is not a file and a function', () => {
    expect(functionsNamed(graph, [SAVE])).toEqual({ found: [], missing: [{ asked: SAVE, why: 'name a function as <file>#<function>', near: [] }] });
  });
});
