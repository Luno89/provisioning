import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { timingsFileOf } from './gate-runs.js';
import { timingRecord } from './timing-record.js';

const CHECKOUT = resolve(import.meta.dirname, '..', '..');

describe('the record a run outside any gate is judged against', () => {
  it('is the one the gates of this repository keep, shared by every worktree', () => {
    expect(timingRecord({})).toBe(timingsFileOf(CHECKOUT));
    expect(timingRecord({})).toMatch(/\/\.git\/koala-gates\/timings\.jsonl$/);
  });
});
