import { describe, expect, it } from 'vitest';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { compactTimings, slowerThanUsual, timingsIn, type Timed, overBudget, layerOverBudget, layerStoppedLine, LAYER_BUDGET, stoppedLine, tierOf, timeLimitOf, setupLimitOf, COLLECTOR_BUDGET, collectorStopped, UNIT_HANG_BUDGET, timedRunOf } from './timings.js';

const timed = (commit: string, name: string, seconds: number, kind: Timed['kind'] = 'step'): Timed => ({ at: '2026-11-10T00:00:00Z', commit, kind, name, seconds });

describe('what a gate run took that it usually does not', () => {
  it('names a step much slower than its usual time over its last runs', () => {
    const history = [timed('a', 'lint', 90), timed('b', 'lint', 95), timed('c', 'lint', 85), timed('now', 'lint', 300)];
    expect(slowerThanUsual(history, 'now')).toEqual(['step lint: 5.0 min, usually 90 s over its last 3 runs']);
  });

  it('says nothing for a small change, a step with no history, or a slow step that is only a little slower', () => {
    expect(slowerThanUsual([timed('a', 'unit', 10), timed('now', 'unit', 40)], 'now')).toEqual([]);
    expect(slowerThanUsual([timed('now', 'new step', 900)], 'now')).toEqual([]);
    expect(slowerThanUsual([timed('a', 'checks', 2800), timed('now', 'checks', 3300)], 'now')).toEqual([]);
  });

  it('compares only the latest runs, and a check and a step of the same name apart', () => {
    const history = [
      ...['1', '2', '3', '4', '5', '6', '7'].map((commit, index) => timed(commit, 'odoo', index < 2 ? 3000 : 600)),
      timed('x', 'odoo', 60, 'check'),
      timed('now', 'odoo', 1000),
      timed('now', 'odoo', 70, 'check'),
    ];
    expect(slowerThanUsual(history, 'now')).toEqual(['step odoo: 16.7 min, usually 10.0 min over its last 5 runs']);
  });
});

describe('tests that take too long', () => {
  it('names a unit test past a second and an integration test past thirty, slowest first, and nothing within its budget', () => {
    expect(overBudget([
      { name: 'a.test.ts > quick', tier: 'unit', seconds: 0.2 },
      { name: 'b.test.ts > slow', tier: 'unit', seconds: 1.4 },
      { name: 'c.integration.test.ts > fine', tier: 'integration', seconds: 12 },
      { name: 'd.integration.test.ts > slower', tier: 'integration', seconds: 95 },
    ])).toEqual([
      'd.integration.test.ts > slower: 95 s, over the 30 s an integration test may take',
      'b.test.ts > slow: 1.4 s, over the 1 s a unit test may take',
    ]);
  });
});

describe('unit under the coverage gather', () => {
  it('is a coverage run only while the gather asks for coverage', () => {
    expect(timedRunOf({ COUPLING_COVERAGE: '/runs' })).toBe('coverage');
    expect(timedRunOf({})).toBe('plain');
  });

  it('gives a unit test and hook 10 s that only stop a hang, and every other layer its own budget as in the plain run', () => {
    expect(UNIT_HANG_BUDGET).toBe(10);
    expect(timeLimitOf('unit', 'coverage')).toBe(10_000);
    expect(setupLimitOf('unit', 'coverage')).toBe(10_000);
    expect(timeLimitOf('unit', 'plain')).toBe(1_000);
    expect(setupLimitOf('unit', 'plain')).toBe(1_000);
    expect(timeLimitOf('component', 'coverage')).toBe(10_000);
    expect(setupLimitOf('container', 'coverage')).toBe(120_000);
  });

  it('judges no unit test\'s time, and every other layer\'s as in the plain run', () => {
    const tests = [
      { name: 'b.test.ts > slow', tier: 'unit', seconds: 1.5 },
      { name: 'c.component.test.ts > slow', tier: 'component', seconds: 11 },
    ] as const;
    expect(overBudget(tests, 'coverage')).toEqual(['c.component.test.ts > slow: 11 s, over the 10 s a component test may take']);
    expect(overBudget(tests, 'plain')).toEqual(['c.component.test.ts > slow: 11 s, over the 10 s a component test may take', 'b.test.ts > slow: 1.5 s, over the 1 s a unit test may take']);
  });

  it('names the hang limit when it stops a unit test or hook', () => {
    expect(stoppedLine('a.test.ts > hangs', 'unit', undefined, false, 'coverage')).toBe('a.test.ts > hangs: stopped at 10 s, the hang limit of a unit test under coverage, which judges no unit test\'s time');
    expect(stoppedLine('a.test.ts', 'unit', 'beforeAll', false, 'coverage')).toBe('a.test.ts > beforeAll: stopped at 10 s, the hang limit of a hook of a unit test under coverage, which judges no unit test\'s time');
    expect(stoppedLine('a.component.test.ts > hangs', 'component', undefined, false, 'coverage')).toBe('a.component.test.ts > hangs: stopped at 10 s, the most a component test may take');
  });
});

describe('the budgets each layer is held to', () => {
  const tests = [
    { name: 'a.component.test.ts > fine', tier: 'component', seconds: 9 },
    { name: 'b.component.test.ts > slow', tier: 'component', seconds: 11 },
    { name: 'c.contract.test.ts > slow', tier: 'contract', seconds: 12 },
    { name: 'd.container.test.ts > fine', tier: 'container', seconds: 59 },
    { name: 'e.container.test.ts > slow', tier: 'container', seconds: 75 },
    { name: 'f.integration.test.ts > slower', tier: 'integration', seconds: 95 },
  ] as const;

  it('names a component or contract test past ten seconds and a container test past a minute', () => {
    expect(overBudget(tests)).toEqual([
      'f.integration.test.ts > slower: 95 s, over the 30 s an integration test may take',
      'e.container.test.ts > slow: 75 s, over the 60 s a container test may take',
      'c.contract.test.ts > slow: 12 s, over the 10 s a contract test may take',
      'b.component.test.ts > slow: 11 s, over the 10 s a component test may take',
    ]);
  });

  it('gives each layer\'s tests and hooks their layer\'s budget as the time they are stopped at', () => {
    expect(timeLimitOf('unit')).toBe(1_000);
    expect(timeLimitOf('component')).toBe(10_000);
    expect(timeLimitOf('container')).toBe(60_000);
    expect(timeLimitOf('integration')).toBe(30_000);
    expect(setupLimitOf('component')).toBe(10_000);
  });

  it('gives a dependency or container file\'s shared setup 120 s while each of its tests keeps 60 s', () => {
    expect(setupLimitOf('dependency')).toBe(120_000);
    expect(setupLimitOf('container')).toBe(120_000);
    expect(timeLimitOf('container')).toBe(60_000);
  });

  it('says which test or hook was stopped, in which layer, at which budget', () => {
    expect(stoppedLine('a.component.test.ts > hangs', 'component')).toBe('a.component.test.ts > hangs: stopped at 10 s, the most a component test may take');
    expect(stoppedLine('a.container.test.ts', 'container', 'beforeAll')).toBe('a.container.test.ts > beforeAll: stopped at 120 s, the most a hook of a container test may take');
    expect(stoppedLine('a.test.ts', 'unit', 'beforeAll')).toBe('a.test.ts > beforeAll: stopped at 1 s, the most a hook of a unit test may take');
  });

  it('gives the coupling collector\'s hooks 10 s of their own, whatever the layer, and names them when one is stopped', () => {
    expect(COLLECTOR_BUDGET).toBe(10);
    expect(collectorStopped('Hook timed out in 10000ms.', 'unit')).toBe(true);
    expect(collectorStopped('Hook timed out in 1000ms.', 'unit')).toBe(false);
    expect(collectorStopped('Hook timed out in 120000ms.', 'container')).toBe(false);
    expect(stoppedLine('a.test.ts', 'unit', 'afterEach', true)).toBe('a.test.ts > afterEach: stopped at 10 s, the most the coupling collector\'s hook may take');
  });

  it('holds the old integration files to a whole-layer budget like every other layer', () => {
    expect(LAYER_BUDGET.integration).toBe(900);
    expect(layerOverBudget('integration', 901)).toBe('the integration layer took 15.0 min, over the 15.0 min it may take');
  });

  it('names the layer it stopped, its budget, and the files still running', () => {
    expect(layerStoppedLine('unit', 120, ['apps/backend/src/a.test.ts: a › hangs'])).toBe('the unit layer was stopped at 2.0 min, the most it may take, while running:\n  apps/backend/src/a.test.ts: a › hangs');
    expect(layerStoppedLine('container', 900, [])).toBe('the container layer was stopped at 15.0 min, the most it may take, before any of its files had started');
  });

  it('names a whole layer that took longer than it may, and says nothing of one within it', () => {
    expect(layerOverBudget('unit', 150)).toBe('the unit layer took 2.5 min, over the 2.0 min it may take');
    expect(layerOverBudget('unit', 121)).toBe('the unit layer took 2.0 min, over the 2.0 min it may take');
    expect(layerOverBudget('container', 900)).toBeUndefined();
    expect(layerOverBudget('component', 301)).toBe('the component layer took 5.0 min, over the 5.0 min it may take');
  });
});

describe('the layer of a test project', () => {
  it('is the project\'s name when that names a layer', () => {
    expect(tierOf('container')).toBe('container');
    expect(tierOf('integration')).toBe('integration');
  });

  it('is refused for any other name, since such a project would have no budget', () => {
    expect(() => tierOf('e2e')).toThrow('the test project e2e is no layer');
  });
});

describe('the timings a gate keeps between runs', () => {
  const row = (name: string, commit: string, seconds = 1): Timed => ({ at: `2026-12-06T00:00:0${commit.length}Z`, commit, kind: 'test', name, seconds });

  it('keeps, for each test, only the runs on the commits its slower-than-usual judgement reads, so the file stops growing', () => {
    const commits = ['c1', 'c2', 'c3', 'c4', 'c5', 'c6', 'c7', 'c8'];
    const kept = compactTimings([...commits.map((commit) => row('a', commit)), row('b', 'c1'), row('b', 'c1', 2)]);
    expect(kept.filter((one) => one.name === 'a').map((one) => one.commit)).toEqual(['c3', 'c4', 'c5', 'c6', 'c7', 'c8']);
    expect(kept.filter((one) => one.name === 'b')).toHaveLength(2);
  });

  it('judges what is slower the same from what it keeps as from everything', () => {
    const history = ['c1', 'c2', 'c3', 'c4', 'c5', 'c6', 'c7'].map((commit, at) => row('a', commit, at === 6 ? 30 : 10));
    expect(slowerThanUsual(compactTimings(history), 'c7')).toEqual(slowerThanUsual(history, 'c7'));
  });

  it('reads the file a piece at a time, whatever its size, lines split across pieces included', () => {
    const file = join(mkdtempSync(join(tmpdir(), 'timings-')), 'timings.jsonl');
    const rows = [row('a test with a long name', 'c1', 1.5), row('b', 'c2'), row('c', 'c3', 3)];
    writeFileSync(file, rows.map((one) => `${JSON.stringify(one)}\n`).join(''));
    expect(timingsIn(file, 7)).toEqual(rows);
  });
});
