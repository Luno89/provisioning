import { describe, expect, it } from 'vitest';
import { droppedPastGap, type Miss } from './dropped-requests.js';

const miss = (at: string): Miss => ({ at: new Date(`2026-12-07T08:41:${at}Z`), what: `${at} answered 502` });

describe('requests dropped past the gap an upgrade is allowed', () => {
  it('passes an upgrade that dropped nothing', () => {
    expect(droppedPastGap([], 10_000)).toEqual([]);
  });

  it('passes the misses of one gap no longer than allowed', () => {
    expect(droppedPastGap([miss('50'), miss('54'), miss('58')], 10_000)).toEqual([]);
  });

  it('names every miss when they span longer than allowed', () => {
    expect(droppedPastGap([miss('40'), miss('45'), miss('51')], 10_000)).toEqual(['40 answered 502', '45 answered 502', '51 answered 502']);
  });

  it('names every miss when an upgrade drops requests in two gaps further apart than allowed', () => {
    expect(droppedPastGap([miss('20'), miss('58')], 10_000)).toEqual(['20 answered 502', '58 answered 502']);
  });

  it('allows no gap at all when none is allowed', () => {
    expect(droppedPastGap([miss('50')], 0)).toEqual(['50 answered 502']);
  });
});
