import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { followProgress, REDRAW_MS, type ProgressSource } from './progress-follow.js';
import { MIN } from './fixture-runs.js';
import { fileEnded, planned, progressLines, type RunStatus } from './test-runs.js';

const FILE = 'apps/backend/src/machines/a.container.test.ts';
const going: RunStatus = { pid: 2, checkout: '/c', workspace: 'apps/backend', group: 'g', startedAt: 0, files: {}, layers: planned([{ layer: 'container', file: FILE }], 0) };
const done: RunStatus = { ...going, layers: fileEnded(going.layers!, 'container', FILE, false, MIN) };
const elsewhere: RunStatus = { ...going, pid: 9, group: 'other', workspace: 'packages/provision' };

function aSource(live: RunStatus[], ended: RunStatus[] = []): ProgressSource & { now: (live: RunStatus[], ended?: RunStatus[]) => void } {
  let current = { live, ended };
  let changed = (): void => undefined;
  return {
    runs: () => current.live,
    ended: () => current.ended,
    changes: (told) => { changed = told; return () => { changed = () => undefined; }; },
    now: (nextLive, nextEnded = []) => { current = { live: nextLive, ended: nextEnded }; changed(); },
  };
}

const block = (runs: RunStatus[], now: number): string => `${progressLines(runs, now).join('\n')}\n`;
const UP_AND_CLEAR = (lines: number): string => `\x1b[${lines}A\x1b[0J`;

beforeEach(() => { vi.useFakeTimers(); vi.setSystemTime(0); });
afterEach(() => { vi.useRealTimers(); });

describe('the progress of a gather, in a terminal', () => {
  it('draws its own group\'s runs at once, draws them again in place as they change and as time goes by, and keeps a run that ended', () => {
    const written: string[] = [];
    const source = aSource([going, elsewhere]);
    const follow = followProgress(source, (text) => written.push(text), { group: 'g', redraw: true });
    expect(written).toEqual([block([going], 0)]);
    vi.advanceTimersByTime(REDRAW_MS);
    expect(written.at(-1)).toBe(`${UP_AND_CLEAR(progressLines([going], 0).length)}${block([going], REDRAW_MS)}`);
    source.now([], [done]);
    expect(written.at(-1)).toBe(`${UP_AND_CLEAR(progressLines([going], REDRAW_MS).length)}${block([done], REDRAW_MS)}`);
    follow.stop();
    vi.advanceTimersByTime(10 * REDRAW_MS);
    expect(written).toHaveLength(3);
  });

  it('puts a line it is told above the lines it draws, so the line stays', () => {
    const written: string[] = [];
    const follow = followProgress(aSource([going]), (text) => written.push(text), { group: 'g', redraw: true });
    follow.say('apps/backend: quiet 4 min');
    expect(written.at(-1)).toBe(`${UP_AND_CLEAR(progressLines([going], 0).length)}apps/backend: quiet 4 min\n${block([going], 0)}`);
    follow.stop();
  });
});

describe('the progress of a gather, where nothing redraws', () => {
  it('says each layer once as it ends, and the lines it is told as they come', () => {
    const written: string[] = [];
    const source = aSource([going]);
    const follow = followProgress(source, (text) => written.push(text), { group: 'g', redraw: false });
    vi.advanceTimersByTime(10 * REDRAW_MS);
    expect(written).toEqual([]);
    source.now([], [done]);
    source.now([], [done]);
    follow.say('apps/backend: quiet 4 min');
    expect(written).toEqual(['apps/backend · container: 1 file in 1 min\n', 'apps/backend: quiet 4 min\n']);
    follow.stop();
  });
});
