import { describe, expect, it } from 'vitest';
import { failedLately, inOrder, type Orderable } from './run-order.js';

const one = (file: string, more: Partial<Orderable> = {}): Orderable => ({ file, group: 0, layer: 'unit', isolated: true, first: false, ...more });
const files = (all: readonly Orderable[]): string[] => inOrder(all).map(({ file }) => file);

describe('the order a layer\'s files start in', () => {
  it('starts what failed lately and what the change reaches first, the soonest answer first, then the rest, longest first, so no long file is left to run alone at the end', () => {
    expect(files([
      one('quick.test.ts', { usual: 1 }),
      one('reached-slow.test.ts', { usual: 40, first: true }),
      one('slow.test.ts', { usual: 90 }),
      one('reached-quick.test.ts', { usual: 2, first: true }),
      one('middle.test.ts', { usual: 9 }),
    ])).toEqual(['reached-quick.test.ts', 'reached-slow.test.ts', 'slow.test.ts', 'middle.test.ts', 'quick.test.ts']);
  });

  it('starts a file no run has timed before the timed ones, since it may be long, by name', () => {
    expect(files([one('timed.test.ts', { usual: 90 }), one('b-new.test.ts'), one('a-new.test.ts')])).toEqual(['a-new.test.ts', 'b-new.test.ts', 'timed.test.ts']);
    expect(files([one('timed.test.ts', { usual: 0.1, first: true }), one('b-new.test.ts', { first: true }), one('a-new.test.ts', { first: true })])).toEqual(['a-new.test.ts', 'b-new.test.ts', 'timed.test.ts']);
  });

  it('never moves a file across vitest\'s own groups, its layer or its isolation, cheapest layer first', () => {
    expect(files([
      one('later-group.test.ts', { group: 1, first: true, usual: 1 }),
      one('c.container.test.ts', { layer: 'container', first: true, usual: 1 }),
      one('shared.test.ts', { isolated: false, first: true, usual: 1 }),
      one('u.test.ts', { usual: 50 }),
    ])).toEqual(['u.test.ts', 'shared.test.ts', 'c.container.test.ts', 'later-group.test.ts']);
  });
});

describe('a file that failed lately', () => {
  it('is one whose last failure is newer than the oldest pass its timing record still keeps, or that has no pass kept', () => {
    expect(failedLately([{ at: '2026-12-29T00:00:00Z' }], ['2026-12-28T00:00:00Z', '2026-12-30T00:00:00Z'])).toBe(true);
    expect(failedLately([{ at: '2026-12-27T00:00:00Z' }], ['2026-12-28T00:00:00Z', '2026-12-30T00:00:00Z'])).toBe(false);
    expect(failedLately([{ at: '2026-12-27T00:00:00Z' }], [])).toBe(true);
    expect(failedLately([], [])).toBe(false);
  });
});
