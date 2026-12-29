import { describe, expect, it } from 'vitest';
import { recorded, tableOf } from './last-passed.js';

describe('when each live suite last passed, and whether that pass was run alone', () => {
  const before = { 'release-live': { passed: '2026-12-01T10:00:00.000Z', failed: '2026-12-02T10:00:00.000Z' } };

  it('keeps a pass run alone as what it is, and shows it so', () => {
    const ledger = recorded(before, 'release-live', true, '2026-12-28T18:30:00.000Z', true);
    expect(ledger).toEqual({ 'release-live': { passed: '2026-12-28T18:30:00.000Z', failed: '2026-12-02T10:00:00.000Z', alone: true } });
    expect(tableOf(ledger)).toContain('| `release-live` | 2026-12-28 18:30, run alone | 2026-12-02 10:00 |');
  });

  it('drops the word once the suite passes with every lower layer passed on its commit', () => {
    const alone = recorded(before, 'release-live', true, '2026-12-28T18:30:00.000Z', true);
    const ledger = recorded(alone, 'release-live', true, '2026-12-29T09:00:00.000Z', false);
    expect(ledger).toEqual({ 'release-live': { passed: '2026-12-29T09:00:00.000Z', failed: '2026-12-02T10:00:00.000Z' } });
    expect(tableOf(ledger)).toContain('| `release-live` | 2026-12-29 09:00 | 2026-12-02 10:00 |');
  });

  it('leaves what the last pass was when a run fails', () => {
    const alone = recorded(before, 'release-live', true, '2026-12-28T18:30:00.000Z', true);
    expect(recorded(alone, 'release-live', false, '2026-12-29T09:00:00.000Z', false)).toEqual({ 'release-live': { passed: '2026-12-28T18:30:00.000Z', failed: '2026-12-29T09:00:00.000Z', alone: true } });
  });
});
