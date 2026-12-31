import { describe, expect, it } from 'vitest';
import type { Failures } from './audits.js';
import { aloneCommands, changedSaid, failedSaidOwed, openFailures, owedFailures, ownTestsOf, ranLong, settled, unrun, type Place } from './owed.js';

const UNIT = 'apps/backend/src/a/a.test.ts';
const CONTAINER = 'packages/environments/src/k3s.container.test.ts';
const REPO_TEST = 'tests/coupling/shell-trace.integration.test.ts';
const main: Place = { branch: 'main', holds: () => false, exists: () => true };
const onMain = (at: string, more: object = {}) => ({ at, why: 'broke', branch: 'main', commit: 'c1', ...more });

describe('which failures on record still stand on a branch', () => {
  it('are the test files whose last failure there no long run has seen pass since, cheapest layer first', () => {
    const failures: Failures = {
      [REPO_TEST]: [onMain('2026-12-30T01:00:00Z')],
      [CONTAINER]: [onMain('2026-12-30T01:00:00Z')],
      [UNIT]: [onMain('2026-12-30T00:00:00Z', { passed: '2026-12-30T00:30:00Z' }), onMain('2026-12-30T01:00:00Z')],
      'apps/backend/src/b.test.ts': [onMain('2026-12-30T01:00:00Z', { passed: '2026-12-30T02:00:00Z' })],
    };
    expect(openFailures(failures, main).map((one) => one.file)).toEqual([UNIT, CONTAINER, REPO_TEST]);
  });

  it('leave out another branch\'s, one recorded before a failure said its branch, a file that is gone, and what names no test file', () => {
    const failures: Failures = {
      [UNIT]: [{ ...onMain('2026-12-30T01:00:00Z'), branch: 'fix/other' }],
      [REPO_TEST]: [{ at: '2026-12-30T01:00:00Z', why: 'broke' }],
      [CONTAINER]: [onMain('2026-12-30T01:00:00Z')],
      'setup: apps/backend container': [onMain('2026-12-30T01:00:00Z')],
      'tests/release-live.ts': [onMain('2026-12-30T01:00:00Z')],
      'tests/tiers/fixture-fail/a.test.ts': [onMain('2026-12-30T01:00:00Z')],
    };
    expect(openFailures(failures, { ...main, exists: (file) => file !== CONTAINER })).toEqual([]);
  });

  it('follow the commit where a checkout has no branch, since a soak runs on a commit', () => {
    const failures: Failures = { [UNIT]: [onMain('2026-12-30T01:00:00Z')] };
    expect(openFailures(failures, { ...main, branch: 'HEAD' })).toEqual([]);
    expect(openFailures(failures, { ...main, branch: 'HEAD', holds: (commit) => commit === 'c1' })).toHaveLength(1);
  });

  it('are owed until the file passes on this very code, after it failed', () => {
    const open = openFailures({ [UNIT]: [onMain('2026-12-30T01:00:00.000Z')], [REPO_TEST]: [onMain('2026-12-30T01:00:00.000Z')] }, main);
    expect(owedFailures(open, new Map()).map((one) => one.file)).toEqual([UNIT, REPO_TEST]);
    expect(owedFailures(open, new Map([[UNIT, '2026-12-30T00:59:00.000Z'], [REPO_TEST, '2026-12-30T01:01:00.000Z']])).map((one) => one.file)).toEqual([UNIT]);
  });

  it('are settled for good by a long run that passes the file, and by nothing on another branch', () => {
    const failures: Failures = { [UNIT]: [onMain('t0'), onMain('t1')], [REPO_TEST]: [{ ...onMain('t1'), branch: 'fix/other' }] };
    const after = settled(failures, [UNIT, REPO_TEST, CONTAINER], 'main', 't2');
    expect(after[UNIT]).toEqual([onMain('t0'), onMain('t1', { passed: 't2' })]);
    expect(after[REPO_TEST]).toEqual(failures[REPO_TEST]);
    expect(settled(after, [UNIT], 'main', 't3')).toBe(after);
  });
});

describe('the command that runs test files alone', () => {
  it('is one for each workspace and layer, cheapest layer first, run from the workspace', () => {
    expect(aloneCommands([REPO_TEST, CONTAINER, UNIT, 'tests/lib/gates.test.ts'])).toEqual([
      'cd apps/backend && npx vitest run --project unit src/a/a.test.ts ../../tests/lib/gates.test.ts',
      'cd packages/environments && npx vitest run --project container src/k3s.container.test.ts',
      'cd apps/backend && npx vitest run --project integration ../../tests/coupling/shell-trace.integration.test.ts',
    ]);
  });
});

describe('the test files of its own a change has', () => {
  it('are the changed tests, the tests beside each changed file, and the runner of a changed bats file, never a fixture\'s', () => {
    const there = new Set([UNIT, 'tests/lib/gates.test.ts', 'tests/lib/scripts-bats.test.ts', CONTAINER, 'tests/coupling/fixture/src/x.test.ts']);
    expect(ownTestsOf(['apps/backend/src/a/a.ts', 'tests/lib/gates.test.ts', 'packages/environments/src/k3s.ts', 'scripts/tests/setup.bats', 'tests/coupling/fixture/src/x.ts', 'docs/runbook.md', 'apps/backend/src/gone.test.ts'], (file) => there.has(file)))
      .toEqual([UNIT, 'tests/lib/gates.test.ts', 'tests/lib/scripts-bats.test.ts', CONTAINER]);
  });

  it('are owed while they have not run on this code', () => {
    expect(unrun([UNIT, CONTAINER], new Map([[UNIT, 'at']]))).toEqual([CONTAINER]);
  });
});

describe('a record a change is measured from', () => {
  const gather = { name: 'gather', script: 'test:integration:coupled', at: 'x' };
  it('is one where a long step ran and passed or failed, never one carried, not run, or only a quick step', () => {
    expect(ranLong({ commit: 'a', checked: [{ ...gather, minutes: 90 }] })).toBe(true);
    expect(ranLong({ commit: 'a', failed: [{ ...gather, why: ['a.test.ts: broke'] }] })).toBe(true);
    expect(ranLong({ commit: 'a', failed: [{ name: 'live', script: 'test:v1-live', at: 'x', why: ['not run: no dev stack'] }] })).toBe(false);
    expect(ranLong({ commit: 'a', checked: [{ ...gather, minutes: 0, scope: { ran: 'nothing', since: 'b' } }] })).toBe(false);
    expect(ranLong({ commit: 'a', checked: [{ name: 'lint', script: 'lint', minutes: 1 }] })).toBe(false);
    expect(ranLong(undefined)).toBe(false);
  });
});

describe('what is said of what is owed', () => {
  it('names each file that failed with when, and each changed file\'s test with the commit it is measured from', () => {
    expect(failedSaidOwed([{ file: UNIT, at: '2026-12-30T01:00:00.000Z', why: 'x' }], 'main')).toBe(`1 test file failed on the last run of main and has not passed on this code since: ${UNIT} (2026-12-30T01:00:00.000Z)`);
    expect(changedSaid([UNIT, CONTAINER], '3ce4fa695ddba08bc734')).toBe(`2 test files of what changed since the last long run (3ce4fa695ddb) have not run on this code: ${UNIT}, ${CONTAINER}`);
  });
});
