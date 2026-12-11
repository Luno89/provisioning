import { describe, expect, it } from 'vitest';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { SETUP_HANG_LIMIT, setupLimitAsked, setupStoppedLine, compactTimings, slowerThanUsual, timingsIn, type Timed, overBudget, setupOverBudget, layerOverBudget, layerStoppedLine, layerHangLimit, LAYER_BUDGET, HANG_LIMIT, hangLimitOf, stoppedLine, tierOf } from './timings.js';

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

const R = 'over budget (reported until a baseline)';

describe('tests past their speed budget', () => {
  it('are reported with their time and budget, slowest first, and nothing within its budget', () => {
    expect(overBudget([
      { name: 'a.test.ts > quick', tier: 'unit', seconds: 0.2 },
      { name: 'b.test.ts > slow', tier: 'unit', seconds: 1.4 },
      { name: 'c.integration.test.ts > fine', tier: 'integration', seconds: 12 },
      { name: 'd.integration.test.ts > slower', tier: 'integration', seconds: 95 },
      { name: 'e.container.test.ts > slow', tier: 'container', seconds: 75 },
      { name: 'f.component.test.ts > slow', tier: 'component', seconds: 11 },
    ])).toEqual([
      `d.integration.test.ts > slower: 95 s, past the 30 s budget of an integration test, ${R}`,
      `e.container.test.ts > slow: 75 s, past the 60 s budget of a container test, ${R}`,
      `f.component.test.ts > slow: 11 s, past the 10 s budget of a component test, ${R}`,
      `b.test.ts > slow: 1.4 s, past the 1 s budget of a unit test, ${R}`,
    ]);
  });

  it('report a file whose shared setup took past its layer\'s setup budget', () => {
    expect(setupOverBudget([
      { name: 'a.test.ts', tier: 'unit', seconds: 1.5 },
      { name: 'b.container.test.ts', tier: 'container', seconds: 100 },
      { name: 'c.container.test.ts', tier: 'container', seconds: 130 },
    ])).toEqual([
      `c.container.test.ts: its shared setup took 130 s, past the 120 s budget of the setup of a container test, ${R}`,
      `a.test.ts: its shared setup took 1.5 s, past the 1 s budget of the setup of a unit test, ${R}`,
    ]);
  });
});

describe('the hang limits that stop a test, a hook or a layer', () => {
  it('stop a unit test or hook at 10 s, a component or contract one at 60 s, and the rest at 300 s', () => {
    expect(HANG_LIMIT).toEqual({ unit: 10, component: 60, contract: 60, dependency: 300, container: 300, integration: 300 });
    expect(hangLimitOf('unit')).toBe(10_000);
    expect(hangLimitOf('contract')).toBe(60_000);
    expect(hangLimitOf('integration')).toBe(300_000);
  });

  it('say which test or hook was stopped, in which layer, at which hang limit', () => {
    expect(stoppedLine('a.component.test.ts > hangs', 'component')).toBe('a.component.test.ts > hangs: stopped at 60 s, the hang limit of a component test');
    expect(stoppedLine('a.container.test.ts', 'container', 'beforeAll')).toBe('a.container.test.ts > beforeAll: stopped at 300 s, the hang limit of a hook of a container test');
    expect(stoppedLine('a.test.ts', 'unit', 'afterEach')).toBe('a.test.ts > afterEach: stopped at 10 s, the hang limit of a hook of a unit test');
  });

  it('stop a layer at twice its budget, naming the files still running', () => {
    expect(layerHangLimit(LAYER_BUDGET.unit)).toBe(240);
    expect(layerStoppedLine('unit', 120, ['apps/backend/src/a.test.ts: a › hangs'])).toBe('the unit layer was stopped at 4.0 min, its hang limit, twice its 2.0 min budget, while running:\n  apps/backend/src/a.test.ts: a › hangs');
    expect(layerStoppedLine('container', 900, [])).toBe('the container layer was stopped at 30.0 min, its hang limit, twice its 15.0 min budget, before any of its files had started');
    expect(layerStoppedLine('unit', 120, [], ['backend', 'frontend'])).toBe('the unit layer was stopped at 4.0 min, its hang limit, twice its 2.0 min budget, after backend, frontend had run, before any file of the next had started');
  });
});

describe('the hang limit of a layer\'s global setup', () => {
  it('is ten minutes, and a run may only bring it down', () => {
    expect(SETUP_HANG_LIMIT).toBe(600);
    expect(setupLimitAsked(undefined)).toBe(600);
    expect(setupLimitAsked('2')).toBe(2);
    expect(() => setupLimitAsked('601')).toThrow('KOALA_SETUP_HANG_LIMIT=601 is no number of seconds above zero and at most the 600 s a layer\'s global setup may hang; a limit only comes down');
    expect(() => setupLimitAsked('soon')).toThrow('KOALA_SETUP_HANG_LIMIT=soon is no number');
  });

  it('names the layer and the setup step it was stopped in', () => {
    expect(setupStoppedLine('container', 600, 'Temporal, answering over TLS')).toBe('the container layer\'s global setup was stopped at 10.0 min, its hang limit, in its step Temporal, answering over TLS');
    expect(setupStoppedLine('unit', 2, undefined)).toBe('the unit layer\'s global setup was stopped at 2 s, its hang limit, outside any named step');
  });
});

describe('a layer past its speed budget', () => {
  it('is reported with its time and the budget it ran under, and nothing is said of one within it', () => {
    expect(LAYER_BUDGET.integration).toBe(900);
    expect(layerOverBudget('integration', 901)).toBe(`the integration layer took 15.0 min, past its 15.0 min budget, ${R}`);
    expect(layerOverBudget('unit', 150)).toBe(`the unit layer took 2.5 min, past its 2.0 min budget, ${R}`);
    expect(layerOverBudget('unit', 7, 6)).toBe(`the unit layer took 7 s, past its 6 s budget, ${R}`);
    expect(layerOverBudget('container', 900)).toBeUndefined();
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
  const row = (name: string, commit: string, seconds = 1, at = `2026-12-06T00:00:0${commit.replace(/\D/g, '') || '0'}Z`): Timed => ({ at, commit, kind: 'test', name, seconds });

  it('keeps, for each active test, only the latest row per commit across the commits its slower-than-usual judgement reads, and drops retired tests from older commits', () => {
    const commits = ['c1', 'c2', 'c3', 'c4', 'c5', 'c6', 'c7', 'c8'];
    const kept = compactTimings([row('old', 'c0'), ...commits.map((commit) => row('a', commit)), row('b', 'c1'), row('b', 'c1', 2)], 8);
    expect(kept.filter((one) => one.name === 'a').map((one) => one.commit)).toEqual(['c3', 'c4', 'c5', 'c6', 'c7', 'c8']);
    expect(kept.filter((one) => one.name === 'b')).toEqual([row('b', 'c1', 2)]);
    expect(kept.filter((one) => one.name === 'old')).toEqual([]);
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
