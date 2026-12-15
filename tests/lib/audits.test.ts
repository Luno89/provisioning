import { describe, expect, it } from 'vitest';
import { auditFileOf, auditHolds, auditOwed, auditRefusal, ledgerCheckoutOf, owedAudits, withFailure } from './audits.js';

const at = (...times: string[]) => times.map((time) => ({ at: time }));

describe('a test that fails twice', () => {
  it('owes an audit from its second failure since the last one, and not before', () => {
    expect(auditOwed(at('2026-11-01T00:00:00Z'), undefined)).toBe(false);
    expect(auditOwed(at('2026-11-01T00:00:00Z', '2026-11-02T00:00:00Z'), undefined)).toBe(true);
    expect(auditOwed(at('2026-11-01T00:00:00Z', '2026-11-02T00:00:00Z'), '2026-11-01T12:00:00Z')).toBe(false);
    expect(auditOwed(at('2026-11-01T00:00:00Z', '2026-11-02T00:00:00Z', '2026-11-03T00:00:00Z'), '2026-11-01T12:00:00Z')).toBe(true);
  });

  it('compares times, not text, so an audit committed with a local offset counts against failures written in UTC', () => {
    expect(auditOwed(at('2026-11-09T16:11:33.750Z', '2026-11-09T16:12:42.839Z'), '2026-11-09T11:52:45-08:00')).toBe(false);
    expect(auditOwed(at('2026-11-09T20:00:00.000Z', '2026-11-09T20:05:00.000Z'), '2026-11-09T11:52:45-08:00')).toBe(true);
  });

  it('keeps every failure it is told of, for each suite or file apart, with what it failed on', () => {
    const failures = withFailure(withFailure(withFailure({}, 'routes-live', { at: 'a', why: 'exited with code 1' }), 'routes-live', { at: 'b' }), 'src/x.test.ts', { at: 'c', why: 'expected 2 to be 3' });
    expect(failures).toEqual({ 'routes-live': [{ at: 'a', why: 'exited with code 1' }, { at: 'b' }], 'src/x.test.ts': [{ at: 'c', why: 'expected 2 to be 3' }] });
    expect(owedAudits(failures, () => undefined)).toEqual(['routes-live']);
  });

  it('counts the failures of a file that moved to another test layer as one test, the layer being no part of which test it is', () => {
    const before = 'tests/coupling/ends.integration.test.ts';
    const after = 'tests/coupling/ends.component.test.ts';
    const failures = withFailure(withFailure({}, before, { at: '2026-12-01T00:00:00Z' }), after, { at: '2026-12-02T00:00:00Z' });
    expect(owedAudits(failures, () => undefined)).toEqual([after]);
    expect(owedAudits(failures, (name) => (name === before ? '2026-12-03T00:00:00Z' : undefined))).toEqual([]);
    expect(owedAudits(withFailure(failures, after, { at: '2026-12-04T00:00:00Z' }), (name) => (name === before ? '2026-12-01T12:00:00Z' : undefined))).toEqual([after]);
  });

  it('holds a layer\'s setup that failed in two runs to an audit of its own, apart from the files it ran under, and holds the release on it', () => {
    const setup = 'setup: apps/backend component';
    const failures = withFailure(withFailure({}, setup, { at: '2026-12-15T03:39:00Z', why: 'tests/a.component.test.ts: wiping it failed' }), setup, { at: '2026-12-15T06:35:00Z', why: 'tests/b.component.test.ts: graph was not built' });
    expect(owedAudits(failures, () => undefined)).toEqual([setup]);
    expect(auditFileOf(setup)).toBe('tests/audits/setup_apps_backend_component.md');
    expect(auditHolds('release', owedAudits(failures, () => undefined))).toContain('tests/audits/setup_apps_backend_component.md');
    expect(owedAudits(withFailure({}, setup, { at: '2026-12-15T03:39:00Z' }), () => undefined)).toEqual([]);
  });

  it('names where the audit goes, and says what to do', () => {
    expect(auditFileOf('routes-live')).toBe('tests/audits/routes-live.md');
    expect(auditFileOf('apps/backend/src/extensions/grove/grove-run.integration.test.ts')).toBe('tests/audits/apps_backend_src_extensions_grove_grove-run.integration.test.ts.md');
    expect(auditRefusal([])).toBeUndefined();
    expect(auditRefusal(['routes-live'])).toContain('commit what you found as tests/audits/routes-live.md');
  });

  it('holds back a release and a commit\'s soaked mark until the audit is committed, never a merge', () => {
    expect(auditHolds('ship', ['routes-live'])).toBeUndefined();
    expect(auditHolds('release', [])).toBeUndefined();
    expect(auditHolds('soak', [])).toBeUndefined();
    expect(auditHolds('release', ['routes-live'])).toMatch(/^nothing is released: this has failed 2 times since its last audit.*tests\/audits\/routes-live\.md/s);
    expect(auditHolds('soak', ['routes-live'])).toMatch(/^the commit is not marked soaked, so no release is cut from it: this has failed 2 times.*tests\/audits\/routes-live\.md/s);
  });
});

describe('the one ledger every checkout of the repository records its runs in', () => {
  it('is the main checkout, wherever a suite runs, so a failure in a worktree counts toward its audit', () => {
    expect(ledgerCheckoutOf('/home/someone/provisioning/.git')).toBe('/home/someone/provisioning');
  });

  it('is refused for a repository with no checkout of its own, rather than kept nowhere', () => {
    expect(() => ledgerCheckoutOf('/srv/provisioning.git')).toThrow('the repository at /srv/provisioning.git has no checkout of its own to keep the ledger of runs in');
  });
});
