import { describe, expect, it } from 'vitest';
import { droppedPastGap, type Miss } from './dropped-requests.js';

const miss = (at: string, status?: number): Miss => ({ at: new Date(`2026-12-07T08:41:${at}Z`), what: `${at} answered ${status ?? 'ECONNRESET'}`, ...(status === undefined ? {} : { status }) });

describe('requests dropped past the gap an upgrade is allowed', () => {
  it('passes an upgrade that dropped nothing', () => {
    expect(droppedPastGap([], 10_000)).toEqual([]);
  });

  it('passes transient gateway or connection misses within one gap no longer than allowed', () => {
    expect(droppedPastGap([miss('50', 502), miss('54', 503), miss('58')], 10_000)).toEqual([]);
  });

  it('fails immediately on 500 or 4xx answers even inside the allowed gap', () => {
    expect(droppedPastGap([miss('50', 502), miss('52', 500)], 10_000)).toEqual(['50 answered 502', '52 answered 500']);
    expect(droppedPastGap([miss('50', 404)], 10_000)).toEqual(['50 answered 404']);
  });

  it('names every miss when they span longer than allowed', () => {
    expect(droppedPastGap([miss('40', 502), miss('45', 502), miss('51', 502)], 10_000)).toEqual(['40 answered 502', '45 answered 502', '51 answered 502']);
  });

  it('names every miss when an upgrade drops requests in two gaps further apart than allowed', () => {
    expect(droppedPastGap([miss('20', 502), miss('58', 502)], 10_000)).toEqual(['20 answered 502', '58 answered 502']);
  });

  it('allows no gap at all when none is allowed', () => {
    expect(droppedPastGap([miss('50', 502)], 0)).toEqual(['50 answered 502']);
  });
});
