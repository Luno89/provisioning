import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { freshPlaces } from '../lib/fresh-places.js';
import { HELP, ran, SAVE, SAVE_CALLS_HELP, STORE, STORE_INSERTS, unit } from './code-fixture.js';
import type { Graph } from './graph.js';
import { foldStaged, judgeWith, NO_EVIDENCE, type Evidence } from './judging.js';
import { proofsIn } from './proof-store.js';
import { writeRan } from './ran-record.js';
import { RUN_ENDED } from './staged.js';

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

describe('the runs staged since the last judging', () => {
  const aPlace = freshPlaces('koala-judging-');
  const NOW = { [SAVE]: 's1', [HELP]: 'h1' };
  const ranSave = (folder: string, name: string, test: string): void =>
    writeRan(join(folder, name), { testFile: test, files: { [SAVE]: [ran(1, 'save')] }, hashes: { [SAVE]: 's1', [test]: 't1' } });
  const ended = (folder: string, at: string, results: Record<string, string>): void => writeFileSync(join(folder, RUN_ENDED), JSON.stringify({ at, results }));
  const aRun = (staged: string, tag: string): string => { const folder = join(staged, tag); mkdirSync(folder, { recursive: true }); return folder; };
  const kept = (store: string) => proofsIn(store).map(({ test, at, passed, files }) => ({ test, at, passed, files })).sort((a, b) => a.test.localeCompare(b.test));
  const aStaging = (tests: readonly string[]): { staged: string; store: string; first: string } => {
    const place = aPlace();
    const staged = join(place, 'staged');
    const first = aRun(staged, 'r1');
    for (const test of tests) ranSave(first, `${test}.json`, test);
    ended(first, '2026-12-13T09:00:00.000Z', { 'save.test.ts': 'passed' });
    return { staged, store: join(place, 'proofs'), first };
  };

  it('keeps each ended run\'s proofs and clears its folder before reading the next, so a run that cannot be read loses none before it', () => {
    const { staged, store, first } = aStaging(['save.test.ts']);
    const broken = aRun(staged, 'r2');
    writeFileSync(join(broken, 'save.json'), '');
    ended(broken, '2026-12-13T10:00:00.000Z', { 'save.test.ts': 'passed' });

    expect(() => foldStaged(staged, store, graph, NOW)).toThrow(`${join(broken, 'save.json')} holds no record of a test file's run`);

    expect(kept(store)).toEqual([{ test: 'save.test.ts', at: '2026-12-13T09:00:00.000Z', passed: true, files: { [SAVE]: 's1' } }]);
    expect(existsSync(first)).toBe(false);
    expect(existsSync(broken)).toBe(true);
  });

  it('folds every ended run, each test\'s later run of the same code in its place, and says what it took, what never ended and what is still going', () => {
    const { staged, store, first } = aStaging(['save.test.ts', 'help.test.ts']);
    const second = aRun(staged, 'r2');
    ranSave(second, 'save.json', 'save.test.ts');
    ended(second, '2026-12-13T10:00:00.000Z', { 'save.test.ts': 'failed' });
    const going = aRun(staged, 'r3');
    ranSave(going, 'save.json', 'save.test.ts');

    expect(foldStaged(staged, store, graph, NOW)).toEqual({ runs: 3, ended: 2, unfinished: ['help.test.ts'], going: [going] });

    expect(kept(store)).toEqual([
      { test: 'help.test.ts', at: '2026-12-13T09:00:00.000Z', passed: false, files: { [SAVE]: 's1' } },
      { test: 'save.test.ts', at: '2026-12-13T10:00:00.000Z', passed: false, files: { [SAVE]: 's1' } },
    ]);
    expect([existsSync(first), existsSync(second), existsSync(going)]).toEqual([false, false, true]);
  });
});
