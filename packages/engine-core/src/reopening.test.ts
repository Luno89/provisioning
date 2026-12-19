import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { REOPEN_FIRST_MS, REOPEN_MOST_MS, reopening, waitOrAbort } from './reopening.js';

beforeEach(() => { vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] }); });
afterEach(() => { vi.useRealTimers(); });

const DOUBLING = [5_000, 10_000, 20_000, 40_000, 60_000, 60_000];

const spreadWithin = (taken: readonly number[], doubling: readonly number[]): boolean =>
  taken.every((wait, at) => wait >= doubling[at]! / 2 && wait <= doubling[at]!);

describe('trying again after something was lost', () => {
  it('says up to 5 s, doubling each time up to a minute, and up to 5 s again once it is back', async () => {
    const again = reopening();
    const said: number[] = [];
    for (let tries = 0; tries < 6; tries += 1) {
      said.push(again.seconds);
      const waited = again.after();
      await vi.advanceTimersByTimeAsync(REOPEN_MOST_MS);
      await waited;
    }
    expect(said).toEqual([5, 10, 20, 40, 60, 60]);
    again.reset();
    expect(again.seconds).toBe(REOPEN_FIRST_MS / 1000);
  });

  it('waits all of each step when its random source says the most, and half when it says the least, never less', () => {
    const most = reopening(REOPEN_FIRST_MS, REOPEN_MOST_MS, () => 0);
    expect(DOUBLING.map(() => most.take())).toEqual(DOUBLING);
    const least = reopening(REOPEN_FIRST_MS, REOPEN_MOST_MS, () => 1 - Number.EPSILON);
    expect(spreadWithin(DOUBLING.map(() => least.take()), DOUBLING)).toBe(true);
    const halves = reopening(REOPEN_FIRST_MS, REOPEN_MOST_MS, () => 1 - Number.EPSILON);
    expect(DOUBLING.map(() => halves.take()).every((wait, at) => wait <= DOUBLING[at]! / 2 + 1)).toBe(true);
  });

  it('spreads every wait at random between half and all of its step, so callers that lost the same thing do not all come back at once', () => {
    const takes = Array.from({ length: 200 }, () => { const again = reopening(); return DOUBLING.map(() => again.take()); });
    expect(takes.every((taken) => spreadWithin(taken, DOUBLING))).toBe(true);
    expect(new Set(takes.map((taken) => taken[0])).size).toBeGreaterThan(1);
  });

  it('runs what it is handed only once the wait is over, never before half of it', async () => {
    const again = reopening(2_000);
    const ran = vi.fn();
    again.later(ran);
    await vi.advanceTimersByTimeAsync(999);
    expect(ran).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1_001);
    expect(ran).toHaveBeenCalledOnce();
    expect(again.seconds).toBe(4);
  });

  it('never hands out more than the seconds it says', () => {
    const again = reopening();
    for (let tries = 0; tries < 6; tries += 1) {
      const said = again.seconds;
      expect(again.take()).toBeLessThanOrEqual(said * 1000);
    }
  });

  it('waits at least as long as the other side asked, then doubles on from there', () => {
    const again = reopening();
    again.atLeast(30_000);
    expect(again.seconds).toBe(30);
    expect(again.take()).toBe(30_000);
    expect(spreadWithin([again.take()], [60_000])).toBe(true);
  });

  it('keeps its own wait when the other side asked for less', () => {
    const again = reopening(20_000);
    again.atLeast(1_000);
    expect(spreadWithin([again.take()], [20_000])).toBe(true);
  });
});

describe('waiting until it is time to try again, unless stopped', () => {
  it('goes on once the wait is over', async () => {
    const waited = waitOrAbort(reopening(2_000), new AbortController().signal);
    let over = false;
    void waited.then(() => { over = true; });
    await vi.advanceTimersByTimeAsync(999);
    expect(over).toBe(false);
    await vi.advanceTimersByTimeAsync(1_001);
    expect(over).toBe(true);
  });

  it('ends at once with why, the moment it is stopped while waiting', async () => {
    const stop = new AbortController();
    let why: unknown;
    void waitOrAbort(reopening(60_000), stop.signal).catch((err: unknown) => { why = err; });
    stop.abort(new Error('the person stopped watching'));
    await vi.advanceTimersByTimeAsync(0);
    expect((why as Error | undefined)?.message).toBe('the person stopped watching');
  });

  it('does not wait at all when it was stopped before', async () => {
    const stop = new AbortController();
    stop.abort(new Error('the person stopped watching'));
    await expect(waitOrAbort(reopening(60_000), stop.signal)).rejects.toThrow('the person stopped watching');
  });
});
