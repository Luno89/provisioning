import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { judge, type CodeUnit, type Run, type UntestedList, type Weights } from '@koala/coupling';
import { heldJudged, modeOf } from './held.js';
import { runsFromProofs, type KeptProof } from './proofs.js';
import type { Graph } from './graph.js';

const WEIGHTS: Weights = { unit: 0.5, component: 0.6, contract: 0.7, container: 0.8, vm: 0.9 };

const ACTIVITIES = 'apps/backend/src/engine-host/temporal/activities.ts';
const ENGINE = 'apps/backend/src/engine/wiring/engine.ts';
const INDEX = 'apps/backend/src/index.ts';
const HOST = 'apps/backend/src/engine-host/host.ts';

const unit = (file: string, name: string, line: number): CodeUnit => ({ id: `${file}:${line}:5`, file, name, line });

const BENCH_ACTIVITY = unit(ACTIVITIES, 'EngineBenchIdleActivity', 524);
const BENCH_IDLE = unit(ENGINE, 'benchIdle', 737);
const INDEX_CALLBACKS = [193, 276, 524, 569, 577, 590, 600, 610, 634].map((line) => unit(INDEX, '(anonymous)', line));
const SAVES = [40, 52, 60].map((line) => unit(HOST, 'save', line));
const UNITS = [BENCH_ACTIVITY, BENCH_IDLE, ...INDEX_CALLBACKS, ...SAVES];

const HOST_TEST: Run = { test: 'apps/backend/src/engine-host/host.test.ts', layer: 'unit', units: [SAVES[0]!.id, SAVES[1]!.id], links: [] };
const judged = (runs: Run[]) => judge({ units: UNITS, links: [], runs, changed: [] }, WEIGHTS);

const BEFORE: UntestedList = {
  [`${ACTIVITIES}#EngineBenchIdleActivity`]: 1,
  [`${ENGINE}#benchIdle`]: 1,
  [`${HOST}#save`]: 3,
  [`${INDEX}#(anonymous)`]: 9,
};

const SECOND_SOAK = judged([HOST_TEST, { test: 'tests/v1-live.ts', layer: 'vm', units: [BENCH_ACTIVITY.id, BENCH_IDLE.id, INDEX_CALLBACKS[2]!.id], links: [] }]);
const THIRD_SOAK = judged([HOST_TEST, { test: 'tests/v1-live.ts', layer: 'vm', units: [], links: [] }]);

describe('the untested list, held by the coupling step of a gate', () => {
  it('is never rewritten by a gate, which says what could leave it and how a person prunes it', () => {
    const held = heldJudged(SECOND_SOAK, BEFORE, 'gate');
    expect(held.write).toBeUndefined();
    expect(held.refused).toBe(false);
    expect(held.lines).toContain(`now tested or gone, prune it: ${HOST}#save (3 -> 1)`);
    expect(held.lines.at(-1)).toBe('1 entry can leave the untested list, which a gate never rewrites: run npm run coupling:prune and commit tests/coupling/untested.json');
  });

  it('keeps what only a live suite\'s measured stack ran, as the second soak of 2026-12-28 did not: that work comes and goes with the stack, and the third soak found it untested again', () => {
    const held = heldJudged(SECOND_SOAK, BEFORE, 'gate');
    const pruneIt = held.lines.filter((line) => line.startsWith('now tested or gone'));
    expect(pruneIt).toEqual([`now tested or gone, prune it: ${HOST}#save (3 -> 1)`]);
    for (const key of [`${ACTIVITIES}#EngineBenchIdleActivity`, `${ENGINE}#benchIdle`, `${INDEX}#(anonymous)`]) {
      expect(held.lines).toContain(`run only while a live suite ran, which comes and goes, so it stays on the untested list until a tier test runs it: ${key}`);
    }
  });

  it('is pruned only by the command a person runs, and then only of what a tier test runs or is gone', () => {
    const pruned = heldJudged(SECOND_SOAK, { ...BEFORE, 'apps/backend/src/gone.ts#removed': 2 }, 'prune');
    expect(pruned.refused).toBe(false);
    expect(pruned.write).toEqual({ ...BEFORE, [`${HOST}#save`]: 1 });
    const next = heldJudged(THIRD_SOAK, pruned.write!, 'gate');
    expect(next.refused).toBe(false);
    expect(next.lines.filter((line) => line.startsWith('new untested function'))).toEqual([]);
  });

  it('refused the third soak only because the second had rewritten the list from what its live suites happened to run', () => {
    const rewritten: UntestedList = { [`${HOST}#save`]: 1, [`${INDEX}#(anonymous)`]: 8 };
    const third = heldJudged(THIRD_SOAK, rewritten, 'gate');
    expect(third.refused).toBe(true);
    expect(third.lines).toContain(`new untested function: ${ACTIVITIES}#EngineBenchIdleActivity (0 -> 1), no test runs line 524`);
    expect(third.lines).toContain(`new untested function: ${ENGINE}#benchIdle (0 -> 1), no test runs line 737`);
    expect(third.lines).toContain(`new untested function: ${INDEX}#(anonymous) (8 -> 9), no test runs lines 193, 276, 524, 569, 577, 590, 600, 610, 634`);
  });

  it('refuses a new untested function in every mode, and never prunes while there is one', () => {
    const fresh = unit('apps/backend/src/new.ts', 'added', 3);
    const withNew = judge({ units: [...UNITS, fresh], links: [], runs: [HOST_TEST], changed: [] }, WEIGHTS);
    for (const mode of ['gate', 'judge', 'prune'] as const) {
      const held = heldJudged(withNew, BEFORE, mode);
      expect(held.refused, mode).toBe(true);
      expect(held.write, mode).toBeUndefined();
      expect(held.lines, mode).toContain('new untested function: apps/backend/src/new.ts#added (0 -> 1), no test runs line 3');
    }
  });

  it('asked for outside a gate without pruning, fails while an entry could leave the list, as it always has', () => {
    expect(heldJudged(SECOND_SOAK, BEFORE, 'judge')).toMatchObject({ refused: true });
    expect(heldJudged(SECOND_SOAK, { ...BEFORE, [`${HOST}#save`]: 1 }, 'judge')).toMatchObject({ refused: false });
  });

  it('never takes a kept proof of other code for this code: a proof whose file has changed since proves none of its functions', () => {
    const graph = { units: Object.fromEntries(UNITS.map((one) => [one.id, one])), edges: [] } as unknown as Graph;
    const stale: KeptProof = { test: 'apps/backend/src/engine/wiring/engine.integration.test.ts', at: '2026-12-27T17:15:09.521Z', passed: true, layer: 'container', files: { [ACTIVITIES]: 'the-blob-it-ran' }, versions: {}, links: [], units: [BENCH_ACTIVITY.id] };
    const { runs } = runsFromProofs([stale], graph, { [ACTIVITIES]: 'the-blob-now' }, () => (line) => line);
    const held = heldJudged(judged([HOST_TEST, ...runs]), BEFORE, 'gate');
    expect(held.lines.filter((line) => line.includes('EngineBenchIdleActivity'))).toEqual([]);
    expect(held.refused).toBe(false);
  });
});

describe('how the coupling rules are asked for', () => {
  it('judges without writing as a gate step, and prunes only when asked to', () => {
    expect(modeOf(['--gate'])).toBe('gate');
    expect(modeOf(['--prune'])).toBe('prune');
    expect(modeOf(['40'])).toBe('judge');
  });

  it('has the gate\'s step judge only, and pruning as a command of its own', () => {
    const scripts = (JSON.parse(readFileSync(new URL('../../package.json', import.meta.url), 'utf8')) as { scripts: Record<string, string> }).scripts;
    expect(scripts['test:coupling']).toBe('tsx tests/coupling/v2-cli.ts --gate');
    expect(scripts['coupling:prune']).toBe('tsx tests/coupling/v2-cli.ts --prune');
    expect(Object.entries(scripts).filter(([name, script]) => name !== 'coupling:prune' && script.includes('v2-cli.ts') && script.includes('--prune'))).toEqual([]);
  });
});
