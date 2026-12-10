import { describe, expect, it } from 'vitest';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { compactTimings, slowerThanUsual, timingsIn, type Timed, overBudget, heldOverBudget, layerOverBudget, tierOf } from './timings.js';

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

  it('holds every layer to its budget but leaves the old integration files only named', () => {
    expect(heldOverBudget(tests)).toEqual([
      'e.container.test.ts > slow: 75 s, over the 60 s a container test may take',
      'c.contract.test.ts > slow: 12 s, over the 10 s a contract test may take',
      'b.component.test.ts > slow: 11 s, over the 10 s a component test may take',
    ]);
  });

  it('names a whole layer that took longer than it may, and says nothing of one within it', () => {
    expect(layerOverBudget('unit', 150)).toBe('the unit layer took 2.5 min, over the 2.0 min it may take');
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
