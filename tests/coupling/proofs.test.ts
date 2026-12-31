import { describe, expect, it } from 'vitest';
import { judge } from '@koala/coupling';
import { HELP, ran, SAVE, SAVE_CALLS_HELP, STORE, STORE_INSERTS, unit } from './code-fixture.js';
import type { Graph } from './graph.js';
import { blobHash, chosenProofs, foldRuns, linesAcross, runsFromProofs, type KeptProof, type StagedRun } from './proofs.js';
import { STARTUP } from './staged.js';
import { codebaseOf } from './v2.js';

const SAVE_TEST = 'apps/backend/src/projects/services/save.test.ts';
const STORE_TEST = 'apps/backend/src/platform/lib/store.integration.test.ts';

const graph: Graph = {
  units: { save: unit('save', SAVE, 'save'), help: unit('help', HELP, 'help'), store: unit('store', STORE, 'store') },
  edges: [SAVE_CALLS_HELP, STORE_INSERTS],
  unresolved: [], unmatched: [], records: [],
};

const NOW = { [SAVE]: 'a1', [HELP]: 'b1', [STORE]: 'c1', [SAVE_TEST]: 'd1', [STORE_TEST]: 'e1' };
const WEIGHTS = { unit: 0.5, component: 0.6, contract: 0.7, container: 0.8, vm: 0.9 };
const NOTHING_KNOWN = () => undefined;
const COMMITTED: Readonly<Record<string, readonly string[]>> = { [SAVE]: ['a8', 'a9'], [HELP]: ['b1'], [SAVE_TEST]: ['d1'] };
const IN_HISTORY = (file: string, hash: string): boolean => (COMMITTED[file] ?? []).includes(hash);
const HASHED = (file: string): boolean => COMMITTED[file] !== undefined;

const saveRun = (passed: boolean, hashes: Record<string, string> = NOW): StagedRun => ({
  test: SAVE_TEST, at: '2026-12-11T10:00:00.000Z', passed, versions: {}, testHash: hashes[SAVE_TEST]!,
  parts: [{ testFile: SAVE_TEST, files: { [SAVE]: [ran(1, 'save')], [HELP]: [ran(1, 'help')] }, hashes: { [SAVE]: hashes[SAVE]!, [HELP]: hashes[HELP]!, [SAVE_TEST]: hashes[SAVE_TEST]! } }],
});
const storeRun = (passed: boolean): StagedRun => ({
  test: STORE_TEST, at: '2026-12-11T10:00:00.000Z', passed, versions: { mongodb: '6.12.0', yaml: '2.9.0' }, testHash: 'e1',
  parts: [{ testFile: STORE_TEST, files: { [STORE]: [ran(1, 'store')] }, hashes: { [STORE]: 'c1', [STORE_TEST]: 'e1' }, reached: { programs: [], connected: true, listened: false, container: false } }],
});

const proof = (over: Partial<KeptProof>): KeptProof => ({ test: SAVE_TEST, at: '2026-12-11T10:00:00.000Z', passed: true, layer: 'unit', testHash: 'd1', files: { [SAVE]: 'a1', [HELP]: 'b1' }, versions: {}, links: [`${SAVE}:2`], units: ['help', 'save'], ...over });

describe('a proof kept per edge, from any run of a test file', () => {
  it('names a file\'s content the way git does, so a run in any checkout is held to the same content', () => {
    expect(blobHash('hello\n')).toBe('ce013625030ba8dba906f756967f9e9ca394464a');
  });

  it('keeps for each run the edges and functions it proved, the content of the files on both sides, the versions its dependency calls ran and the layer, passed or not', () => {
    const [save, store] = foldRuns(graph, [saveRun(true), storeRun(true)], NOW);

    expect(save).toEqual({ test: SAVE_TEST, at: '2026-12-11T10:00:00.000Z', passed: true, layer: 'unit', testHash: 'd1', files: { [SAVE]: 'a1', [HELP]: 'b1' }, ran: { [SAVE]: 'a1', [HELP]: 'b1' }, versions: {}, links: [`${SAVE}:2`], units: ['help', 'save'] });
    expect(store).toMatchObject({ test: STORE_TEST, passed: true, layer: 'component', files: { [STORE]: 'c1' }, versions: { mongodb: '6.12.0' }, links: [`${STORE}:5`], units: ['store'] });
  });

  it('leaves only a failed file\'s own edges unproven: every other file\'s proof still judges', () => {
    const kept = foldRuns(graph, [saveRun(true), storeRun(false)], NOW);
    const { runs, failed } = runsFromProofs(chosenProofs(kept, NOW, IN_HISTORY, HASHED), graph, NOW, NOTHING_KNOWN);
    const judged = judge(codebaseOf(graph, runs, { changed: [] }), WEIGHTS);

    expect(failed).toEqual([STORE_TEST]);
    expect(Object.fromEntries(judged.links.map((link) => [link.id, link.provenAt]))).toEqual({ [`${SAVE}:2`]: ['unit'], [`${STORE}:5`]: [] });
  });

  it('credits nothing in a file whose content changed between the run and the judging, as its lines are no longer the ones that ran', () => {
    const [save] = foldRuns(graph, [saveRun(true, { ...NOW, [HELP]: 'b0' })], NOW);

    expect(save).toMatchObject({ files: { [SAVE]: 'a1' }, links: [], units: ['save'] });
  });

  it('still names every file the run ran, with the content it ran, when one changed before the judging, so a gate can tell the change reaches it', () => {
    const [save] = foldRuns(graph, [saveRun(true, { ...NOW, [HELP]: 'b0' })], NOW);

    expect(save?.ran).toEqual({ [SAVE]: 'a1', [HELP]: 'b0' });
  });

  it('lets an edge\'s proof go stale only when a file on one of its sides changes, keeping the rest of the run', () => {
    const now = { ...NOW, [HELP]: 'b2' };
    const { runs } = runsFromProofs(chosenProofs([proof({})], now, IN_HISTORY, HASHED), graph, now, NOTHING_KNOWN);

    expect(runs).toEqual([{ test: SAVE_TEST, layer: 'unit', units: ['help', 'save'], links: [`${SAVE}:2`], versions: {}, expired: ['help'] }]);
    const judged = judge(codebaseOf(graph, runs, { changed: [] }), WEIGHTS);
    expect(judged.links.find((link) => link.id === `${SAVE}:2`)?.provenAt).toEqual([]);
    expect(judged.functions.find((one) => one.id === 'save')?.runAt).toEqual(['unit']);
  });

  it('keeps a proof when only the test file itself changed', () => {
    const now = { ...NOW, [SAVE_TEST]: 'd2' };

    expect(runsFromProofs(chosenProofs([proof({})], now, IN_HISTORY, HASHED), graph, now, NOTHING_KNOWN).runs[0]?.links).toEqual([`${SAVE}:2`]);
  });

  it('judges a test by its newest run of the code as it is now, before a newer run of other code, and a failure there proves nothing', () => {
    const current = proof({ at: '2026-12-11T09:00:00.000Z' });
    const elsewhere = proof({ at: '2026-12-11T11:00:00.000Z', files: { [SAVE]: 'a9', [HELP]: 'b1' }, links: [] });
    const failedNow = proof({ at: '2026-12-11T10:00:00.000Z', passed: false });

    expect(chosenProofs([current, elsewhere], NOW, IN_HISTORY, HASHED)).toEqual([current]);
    expect(chosenProofs([current, failedNow, elsewhere], NOW, IN_HISTORY, HASHED)).toEqual([failedNow]);
    expect(runsFromProofs([failedNow], graph, NOW, NOTHING_KNOWN)).toEqual({ runs: [], failed: [SAVE_TEST] });
  });

  it('counts the test file itself as part of the code as it is now, so a failed run of an edited test does not outlive the edit', () => {
    const current = proof({ at: '2026-12-11T09:00:00.000Z' });
    const edited = proof({ at: '2026-12-11T10:00:00.000Z', passed: false, testHash: 'd9' });

    expect(chosenProofs([current, edited], NOW, IN_HISTORY, HASHED)).toEqual([current]);
  });

  it('judges a test with no run of the code as it is now by its newest run, its changed sides gone stale', () => {
    const older = proof({ at: '2026-12-11T09:00:00.000Z', files: { [SAVE]: 'a8', [HELP]: 'b1' } });
    const newer = proof({ at: '2026-12-11T11:00:00.000Z', files: { [SAVE]: 'a9', [HELP]: 'b1' } });

    expect(chosenProofs([older, newer], NOW, IN_HISTORY, HASHED)).toEqual([newer]);
  });

  it('judges a tree only by runs of code it holds or held: a newer run of code no commit of its history has, as another worktree\'s red first run is, is not chosen', () => {
    const older = proof({ at: '2026-12-11T09:00:00.000Z', files: { [SAVE]: 'a8', [HELP]: 'b1' } });
    const otherCode = proof({ at: '2026-12-11T11:00:00.000Z', passed: false, files: { [SAVE]: 'x7', [HELP]: 'b1' } });
    const otherTest = proof({ at: '2026-12-11T12:00:00.000Z', passed: false, testHash: 'x9', files: { [SAVE]: 'a9', [HELP]: 'b1' } });

    expect(chosenProofs([older, otherCode, otherTest], NOW, IN_HISTORY, HASHED)).toEqual([older]);
    expect(chosenProofs([otherCode, otherTest], NOW, IN_HISTORY, HASHED)).toEqual([]);
  });

  it('never takes a run that ran no file for a run of the code as it is now: a live suite that failed before its stack was measured does not outlive the newer runs that passed, as it did on 2026-12-28 once one backend file changed', () => {
    const LIVE = 'tests/v1-live.ts';
    const now = { ...NOW, [LIVE]: 'v1' };
    const ranNothing = proof({ test: LIVE, testHash: 'v1', at: '2026-12-28T00:32:05.354Z', passed: false, layer: 'unit', files: {}, ran: {}, links: [], units: [] });
    const passedSince = proof({ test: LIVE, testHash: 'v1', at: '2026-12-28T14:30:08.947Z', layer: 'vm', files: { [SAVE]: 'a9', [HELP]: 'b1' }, ran: { [SAVE]: 'a9', [HELP]: 'b1' } });

    expect(chosenProofs([ranNothing, passedSince], now, IN_HISTORY, HASHED)).toEqual([passedSince]);
    const { runs, failed } = runsFromProofs(chosenProofs([ranNothing, passedSince], now, IN_HISTORY, HASHED), graph, now, NOTHING_KNOWN);
    expect(failed).toEqual([]);
    expect(runs).toMatchObject([{ test: LIVE, layer: 'vm', units: ['help', 'save'], expired: ['save'] }]);
  });

  it('judges a tree only by runs whose every file was its own: a run in another worktree, folded there after the files it changed were edited again, keeps only the files both hold and is no run of this tree', () => {
    const [onMain] = foldRuns(graph, [{ ...saveRun(true), at: '2026-12-11T09:00:00.000Z' }], NOW);
    const redesigned = { ...NOW, [SAVE]: 'x7' };
    const [elsewhere] = foldRuns(graph, [{ ...saveRun(true, redesigned), at: '2026-12-11T11:00:00.000Z' }], { ...NOW, [SAVE]: 'x8' });

    expect(elsewhere).toMatchObject({ files: { [HELP]: 'b1' }, ran: { [SAVE]: 'x7', [HELP]: 'b1' }, units: ['help'] });
    expect(chosenProofs([onMain!, elsewhere!], NOW, IN_HISTORY, HASHED)).toEqual([onMain]);
    expect(chosenProofs([elsewhere!], NOW, IN_HISTORY, HASHED)).toEqual([]);
    expect(chosenProofs([{ ...elsewhere!, passed: false }, onMain!], NOW, IN_HISTORY, HASHED)).toEqual([onMain]);
  });

  it('takes a run for the code as it is now only when every file it ran is as it is now, so a run folded after an edit, which keeps fewer files, never hides the whole run of this code', () => {
    const whole = proof({ at: '2026-12-11T09:00:00.000Z', ran: { [SAVE]: 'a1', [HELP]: 'b1' } });
    const foldedAfterAnEdit = proof({ at: '2026-12-11T11:00:00.000Z', files: { [HELP]: 'b1' }, ran: { [SAVE]: 'a9', [HELP]: 'b1' }, links: [], units: ['help'] });

    expect(chosenProofs([whole, foldedAfterAnEdit], NOW, IN_HISTORY, HASHED)).toEqual([whole]);
    expect(chosenProofs([foldedAfterAnEdit], NOW, IN_HISTORY, HASHED)).toEqual([foldedAfterAnEdit]);
  });

  it('holds a run only to the files this tree holds or ever held: one it ran that no commit knows, as a vendored module or a script the run itself wrote is, neither makes it another tree\'s run nor a run of other code', () => {
    const withUnknown = proof({ ran: { [SAVE]: 'a1', [HELP]: 'b1', 'vendor/decode/index.js': 'v1', 'tests/.coupling/staged/101-5-r/shell-prelude.sh': 'p1' } });
    const older = proof({ at: '2026-12-11T08:00:00.000Z', ran: { [SAVE]: 'a1', [HELP]: 'b1' } });
    const ofAFileSinceRemoved = proof({ at: '2026-12-11T12:00:00.000Z', passed: false, ran: { [SAVE]: 'a1', [HELP]: 'b1', 'apps/backend/src/gone.ts': 'x1' } });
    const everHeld = (file: string): boolean => file === 'apps/backend/src/gone.ts' || HASHED(file);

    expect(chosenProofs([older, withUnknown], NOW, IN_HISTORY, HASHED)).toEqual([withUnknown]);
    expect(chosenProofs([older, withUnknown, ofAFileSinceRemoved], NOW, IN_HISTORY, everHeld)).toEqual([withUnknown]);
  });

  it('drops a run that cannot say which content of its test file it ran, as a run that failed before running anything once kept', () => {
    const unsaid = proof({ at: '2026-12-11T11:00:00.000Z', passed: false, files: {}, links: [], units: [] });
    delete unsaid.testHash;
    const { [SAVE_TEST]: _gone, ...without } = NOW;

    expect(chosenProofs([proof({}), unsaid], NOW, IN_HISTORY, HASHED)).toEqual([proof({})]);
    expect(chosenProofs([unsaid], without, IN_HISTORY, HASHED)).toEqual([]);
  });

  it('ignores a failed run that recorded no code beside any run that did, as it proves nothing either way, so it never hides a pass before or after it, and alone it still says its test failed', () => {
    const now = { ...NOW, [SAVE]: 'a2' };
    const nothingRan = proof({ at: '2026-12-11T09:00:00.000Z', passed: false, files: {}, ran: {}, links: [], units: [] });
    const passedSince = proof({ at: '2026-12-11T11:00:00.000Z', files: { [SAVE]: 'a9', [HELP]: 'b1' } });
    const passedBefore = proof({ at: '2026-12-11T08:00:00.000Z' });

    expect(chosenProofs([nothingRan, passedSince], now, IN_HISTORY, HASHED)).toEqual([passedSince]);
    expect(runsFromProofs(chosenProofs([nothingRan, passedSince], now, IN_HISTORY, HASHED), graph, now, NOTHING_KNOWN)).toEqual({
      runs: [{ test: SAVE_TEST, layer: 'unit', units: ['help', 'save'], links: [`${SAVE}:2`], versions: {}, expired: ['save'] }],
      failed: [],
    });
    expect(chosenProofs([passedBefore, nothingRan], NOW, IN_HISTORY, HASHED)).toEqual([passedBefore]);
    expect(chosenProofs([nothingRan], NOW, IN_HISTORY, HASHED)).toEqual([nothingRan]);
    expect(runsFromProofs(chosenProofs([nothingRan], NOW, IN_HISTORY, HASHED), graph, NOW, NOTHING_KNOWN)).toEqual({ runs: [], failed: [SAVE_TEST] });
  });

  it('still judges a test failed by its newest run that did run code, of the code as it is now or of code changed since, whatever passed before it and whatever ran nothing after it', () => {
    const now = { ...NOW, [SAVE]: 'a2' };
    const passedBefore = proof({ at: '2026-12-11T08:00:00.000Z' });
    const passedOther = proof({ at: '2026-12-11T08:00:00.000Z', files: { [SAVE]: 'a8', [HELP]: 'b1' } });
    const failedHere = proof({ at: '2026-12-11T09:00:00.000Z', passed: false });
    const failedOnChanged = proof({ at: '2026-12-11T09:00:00.000Z', passed: false, files: {}, ran: { [SAVE]: 'a9' }, links: [], units: [] });
    const nothingRan = proof({ at: '2026-12-11T10:00:00.000Z', passed: false, files: {}, ran: {}, links: [], units: [] });

    expect(chosenProofs([passedBefore, failedHere, nothingRan], NOW, IN_HISTORY, HASHED)).toEqual([failedHere]);
    expect(chosenProofs([passedOther, failedOnChanged, nothingRan], now, IN_HISTORY, HASHED)).toEqual([failedOnChanged]);
    expect(runsFromProofs(chosenProofs([passedOther, failedOnChanged, nothingRan], now, IN_HISTORY, HASHED), graph, now, NOTHING_KNOWN)).toEqual({ runs: [], failed: [SAVE_TEST] });
  });

  it('judges a test by a newer run that passed and ran none of this tree\'s code, since that run did run and the test no longer reaches what it once ran', () => {
    const passedBefore = proof({ at: '2026-12-11T08:00:00.000Z' });
    const passedWithoutCode = proof({ at: '2026-12-11T11:00:00.000Z', files: {}, ran: {}, links: [], units: [] });

    expect(chosenProofs([passedBefore, passedWithoutCode], NOW, IN_HISTORY, HASHED)).toEqual([passedWithoutCode]);
  });

  it('holds what the dev stack ran as it started, which no test file runs, to the code it ran alone', () => {
    const startup = proof({ test: STARTUP, layer: 'vm', files: { [SAVE]: 'a1' } });
    delete startup.testHash;

    expect(chosenProofs([startup], NOW, IN_HISTORY, HASHED)).toEqual([startup]);
  });

  it('carries an expired proof\'s functions to where their first line moved in the file as it is now, so a function only a live suite ran is still known to have run', () => {
    const moved: Graph = { ...graph, units: { ...graph.units, [`${SAVE}:5:3`]: unit(`${SAVE}:5:3`, SAVE, 'save', { line: 5, column: 3 }), [`${SAVE}:9:3`]: unit(`${SAVE}:9:3`, SAVE, 'fresh', { line: 9, column: 3 }) } };
    const now = { ...NOW, [SAVE]: 'a2' };
    const live = proof({ test: 'tests/checks-live.ts', layer: 'vm', units: [`${SAVE}:4:3`, `${SAVE}:7:3`, 'help'], links: [] });
    const asked: string[] = [];
    const linesNow = (file: string, was: string, is: string) => { asked.push(`${file} ${was} ${is}`); return (line: number) => (line === 4 ? 5 : undefined); };
    const { runs } = runsFromProofs([live], moved, now, linesNow);

    expect(asked).toEqual([`${SAVE} a1 a2`]);
    expect(runs[0]?.units).toEqual([`${SAVE}:5:3`, 'help']);
    expect(runs[0]?.expired).toEqual([`${SAVE}:5:3`, `${SAVE}:9:3`, 'save']);
    const judged = judge(codebaseOf(moved, runs, { changed: [] }), WEIGHTS);
    expect(judged.provenOnlyLive.map((one) => one.id)).toEqual([`${SAVE}:5:3`]);
    expect(judged.untested.map((one) => one.id)).toEqual([`${SAVE}:9:3`, 'save', 'store']);
  });

  it('keeps an expired proof\'s functions where they were when the content it ran is not known, so nothing moved is credited', () => {
    const moved: Graph = { ...graph, units: { ...graph.units, [`${SAVE}:5:3`]: unit(`${SAVE}:5:3`, SAVE, 'save', { line: 5, column: 3 }) } };
    const now = { ...NOW, [SAVE]: 'a2' };
    const live = proof({ test: 'tests/checks-live.ts', layer: 'vm', units: [`${SAVE}:4:3`], links: [] });
    const { runs } = runsFromProofs([live], moved, now, NOTHING_KNOWN);

    expect(runs[0]?.units).toEqual([`${SAVE}:4:3`]);
    expect(judge(codebaseOf(moved, runs, { changed: [] }), WEIGHTS).provenOnlyLive).toEqual([]);
  });

  it('maps a line of the content a proof ran to the same line now across a diff, and a changed or removed line to none', () => {
    const across = linesAcross(['diff --git a/x b/x', '@@ -3,0 +4,2 @@', '+one', '+two', '@@ -7,2 +9 @@', '-a', '-b', '+c', '@@ -12 +12,0 @@', '-gone'].join('\n'));

    expect([1, 3, 4, 6, 7, 8, 9, 11, 12, 13].map(across)).toEqual([1, 3, 6, 8, undefined, undefined, 10, 12, undefined, 13]);
  });

  it('drops the proofs of a test file that is gone', () => {
    const { [SAVE_TEST]: _gone, ...now } = NOW;

    expect(chosenProofs([proof({})], now, IN_HISTORY, HASHED)).toEqual([]);
  });
});
