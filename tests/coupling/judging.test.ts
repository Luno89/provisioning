import { existsSync, mkdirSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { freshPlaces } from '../lib/fresh-places.js';
import { HELP, ran, SAVE, SAVE_CALLS_HELP, STORE, STORE_INSERTS, unit } from './code-fixture.js';
import type { Graph } from './graph.js';
import { foldedSaid, foldStaged, judgeWith, keptProofs, liveProofSaid, NO_EVIDENCE, refusalsWith, type Evidence, type ToRun } from './judging.js';
import { KEPT_PER_TEST, proofsIn } from './proof-store.js';
import { chosenProofs } from './proofs.js';
import { writeRan } from './ran-record.js';
import { RUN_ENDED, runTag } from './staged.js';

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

describe('which refusals are certain while tests are still to run', () => {
  const wired: Graph = { ...graph, units: { ...graph.units, wire: unit('wire', 'apps/backend/src/platform/wiring/platform.ts', 'wire') } };
  const component = [{ test: 'save.component.test.ts', layer: 'component' as const, units: ['save'], links: [] }];
  const asked = { units: ['save', 'store', 'wire'] };
  const refused = (runs: Evidence['runs'], toRun: Record<string, ToRun[]>) => {
    const { judged, blocking, certain } = refusalsWith(wired, { ...NO_EVIDENCE, runs }, asked, (one) => toRun[one.id] ?? []);
    return { judged, blocking: blocking.map((one) => one.id), certain: certain.map((one) => `${one.id}: ${one.reason}`) };
  };

  it('is, in the judge\'s own words, every refusal once no test still to run could run the function', () => {
    expect(refused(component, {})).toEqual({ judged: 3, blocking: ['save', 'store', 'wire'], certain: ['save: runs only at component; its logic needs a unit test', 'store: no test runs it', 'wire: no test runs it'] });
  });

  it('is not one a test still to run could clear: logic only by a test the coupler counts as a unit test, an adapter and what assembles the app by one at any layer', () => {
    const integration: ToRun = { test: 'a.integration.test.ts', layer: 'container' };
    expect(refused(component, { save: [integration], store: [integration], wire: [integration] }).certain).toEqual(['save: runs only at component; its logic needs a unit test']);
    expect(refused(component, { save: [{ test: 'a.component.test.ts', layer: 'unit' }], store: [integration], wire: [integration] })).toMatchObject({ blocking: ['save', 'store', 'wire'], certain: [] });
  });

  it('is certain for logic no unit test ran once unit is done, though a later layer would change what is said of it', () => {
    expect(refused([], { save: [{ test: 'a.integration.test.ts', layer: 'container' }], store: [{ test: 'b.test.ts', layer: 'unit' }], wire: [{ test: 'b.test.ts', layer: 'unit' }] }).certain).toEqual(['save: no test runs it']);
  });

  it('is nothing for what passes, and says how many functions were judged', () => {
    const passing = [{ test: 'a.test.ts', layer: 'unit' as const, units: ['save', 'store', 'wire'], links: [] }];
    expect(refused(passing, {})).toEqual({ judged: 3, blocking: [], certain: [] });
  });
});

describe('the runs staged since the last judging', () => {
  const aPlace = freshPlaces('koala-judging-');
  const NOW = { [SAVE]: 's1', [HELP]: 'h1' };
  const LIVE = { pid: 101, started: '5' };
  const running = (owner: { pid: number; started: string }): boolean => owner.pid === LIVE.pid && owner.started === LIVE.started;
  const ranSave = (folder: string, name: string, test: string): void =>
    writeRan(join(folder, name), { testFile: test, files: { [SAVE]: [ran(1, 'save')] }, hashes: { [SAVE]: 's1', [test]: 't1' } });
  const ended = (folder: string, at: string, results: Record<string, string>, hashes: Record<string, string> = {}): void => writeFileSync(join(folder, RUN_ENDED), JSON.stringify({ at, results, hashes }));
  const aRun = (staged: string, tag: string): string => { const folder = join(staged, tag); mkdirSync(folder, { recursive: true }); return folder; };
  const kept = (store: string) => proofsIn(store).map(({ test, at, passed, files }) => ({ test, at, passed, files })).sort((a, b) => a.test.localeCompare(b.test));
  const aStaging = (tests: readonly string[], hashes: Record<string, string> = {}): { staged: string; store: string; first: string } => {
    const place = aPlace();
    const staged = join(place, 'staged');
    const first = aRun(staged, 'r1');
    for (const test of tests) ranSave(first, `${test}.json`, test);
    ended(first, '2026-12-13T09:00:00.000Z', { 'save.test.ts': 'passed' }, hashes);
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
    const going = aRun(staged, runTag(LIVE));
    ranSave(going, 'save.json', 'save.test.ts');
    const killed = aRun(staged, runTag({ pid: 202, started: '7' }));
    ranSave(killed, 'store.json', 'store.test.ts');
    const killedAt = statSync(killed).mtime.toISOString();

    const { proofs, ...folded } = foldStaged(staged, store, graph, NOW, running);
    expect(proofs.map(({ test, passed }) => [test, passed])).toEqual([['help.test.ts', false], ['save.test.ts', true], ['save.test.ts', false], ['store.test.ts', false]]);
    expect(folded).toEqual({ runs: 4, ended: 2, unfinished: ['help.test.ts', 'store.test.ts'], going: [going], neverEnded: [{ folder: killed, pid: 202 }] });

    expect(kept(store)).toEqual([
      { test: 'help.test.ts', at: '2026-12-13T09:00:00.000Z', passed: false, files: { [SAVE]: 's1' } },
      { test: 'save.test.ts', at: '2026-12-13T10:00:00.000Z', passed: false, files: { [SAVE]: 's1' } },
      { test: 'store.test.ts', at: killedAt, passed: false, files: { [SAVE]: 's1' } },
    ]);
    expect([existsSync(first), existsSync(second), existsSync(going), existsSync(killed)]).toEqual([false, false, true, false]);
  });

  it('judges a run made since the store was read by reading only that run, and keeps it in the store too', () => {
    const { staged, store } = aStaging(['save.test.ts'], { 'save.test.ts': 't1' });
    const now = { ...NOW, 'save.test.ts': 't1', 'help.test.ts': 't1' };
    const kept = keptProofs({ staged, store, graph, now, history: { inHistory: () => false, everHeld: () => false }, linesNow: () => undefined, running });
    expect(kept.folded).toMatchObject({ runs: 1, ended: 1 });
    expect([...kept.read()].map((proof) => proof.test)).toEqual(['save.test.ts']);
    expect(kept.runs().runs.map((run) => run.test)).toEqual(['save.test.ts']);
    expect(kept.layerOf('help.test.ts')).toBeUndefined();

    const second = aRun(staged, 'r2');
    ranSave(second, 'help.json', 'help.test.ts');
    ended(second, '2026-12-13T10:00:00.000Z', { 'help.test.ts': 'passed' }, { 'help.test.ts': 't1' });
    expect(kept.foldNew()).toMatchObject({ runs: 1, ended: 1 });

    expect(kept.runs().runs.map((run) => run.test)).toEqual(['help.test.ts', 'save.test.ts']);
    expect(kept.layerOf('help.test.ts')).toBe('unit');
    expect(proofsIn(store).map((proof) => proof.test).sort()).toEqual(['help.test.ts', 'save.test.ts']);
  });

  it('keeps each run with the content of its test file as its run ended it, so a file that failed before running anything is tied to the content that failed, and a run that never ended with what its parts say', () => {
    const place = aPlace();
    const staged = join(place, 'staged');
    const store = join(place, 'proofs');
    const first = aRun(staged, 'r1');
    ranSave(first, 'save.json', 'save.test.ts');
    ended(first, '2026-12-13T09:00:00.000Z', { 'save.test.ts': 'passed', 'unwritten.test.ts': 'failed' }, { 'save.test.ts': 't2', 'unwritten.test.ts': 'u1' });
    const killed = aRun(staged, runTag({ pid: 202, started: '7' }));
    ranSave(killed, 'store.json', 'store.test.ts');

    foldStaged(staged, store, graph, NOW, running);

    expect(proofsIn(store).map(({ test, testHash }) => [test, testHash]).sort()).toEqual([['save.test.ts', 't2'], ['store.test.ts', 't1'], ['unwritten.test.ts', 'u1']]);
  });

  it('never lets one checkout\'s runs push another checkout\'s proof out of the store they share, however many times the other runs the same test file on its own code', () => {
    const place = aPlace();
    const store = join(place, 'proofs');
    const main = join(place, 'main', 'tests', '.coupling', 'staged');
    const branch = join(place, 'redesign', 'tests', '.coupling', 'staged');
    const onMain = aRun(main, 'r1');
    ranSave(onMain, 'save.json', 'save.test.ts');
    ended(onMain, '2026-12-13T09:00:00.000Z', { 'save.test.ts': 'passed' }, { 'save.test.ts': 't1' });
    foldStaged(main, store, graph, NOW, running);

    for (let edit = 0; edit < KEPT_PER_TEST + 2; edit += 1) {
      const content = `redesigned-${edit}`;
      const run = aRun(branch, `r${edit}`);
      writeRan(join(run, 'save.json'), { testFile: 'save.test.ts', files: { [SAVE]: [ran(1, 'save')] }, hashes: { [SAVE]: content, 'save.test.ts': 't1' } });
      ended(run, `2026-12-13T1${edit}:00:00.000Z`, { 'save.test.ts': 'passed' }, { 'save.test.ts': 't1' });
      foldStaged(branch, store, graph, { ...NOW, [SAVE]: content }, running);
    }

    const held = proofsIn(store);
    expect(held.filter((proof) => proof.files[SAVE] === 's1').map((proof) => proof.at)).toEqual(['2026-12-13T09:00:00.000Z']);
    expect(held.filter((proof) => proof.files[SAVE] !== 's1')).toHaveLength(KEPT_PER_TEST);
    expect(chosenProofs(held, { ...NOW, 'save.test.ts': 't1' }, () => false, () => false).map((proof) => [proof.at, proof.files])).toEqual([['2026-12-13T09:00:00.000Z', { [SAVE]: 's1' }]]);
  });

  it('says by name each run that never ended and why, apart from the runs still going and the test files a stopped run left unsaid', () => {
    expect(foldedSaid({ runs: 3, ended: 1, unfinished: ['a.test.ts', 'b.test.ts'], going: ['/staged/101-5-r'], neverEnded: [{ folder: '/staged/202-7-r', pid: 202 }, { folder: '/staged/d0e5e6e1' }] })).toEqual([
      '1 runs still going, judged once they end: /staged/101-5-r',
      '/staged/202-7-r never ended: its process 202 is gone, so what it ran is kept as not passed, never as proof',
      '/staged/d0e5e6e1 never ended: it names no process, as only runs staged before runs named theirs do, so what it ran is kept as not passed, never as proof',
      '2 test files their run never said passed or failed (the run was stopped), kept as not passed: a.test.ts, b.test.ts',
    ]);
    expect(foldedSaid({ runs: 1, ended: 1, unfinished: [], going: [], neverEnded: [] })).toEqual([]);
  });
});

describe('what the kept proofs hold of the live suites', () => {
  const run = (test: string, layer: 'unit' | 'vm') => ({ test, layer, units: [], links: [] });

  it('says when no live suite has kept a proof, so code only the live suites run counts as untested until the soak runs measured', () => {
    expect(liveProofSaid([run('save.test.ts', 'unit')], '/repo/.git/koala-coupling/proofs')).toEqual([
      'no live suite has kept a proof in /repo/.git/koala-coupling/proofs, so code only the live suites run counts as no test running it until the soak runs them measured (COUPLING_LIVE=1)',
    ]);
  });

  it('says nothing once a live suite has kept one', () => {
    expect(liveProofSaid([run('save.test.ts', 'unit'), run('tests/v1-live.ts', 'vm')], '/repo/.git/koala-coupling/proofs')).toEqual([]);
  });
});
