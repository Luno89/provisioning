import { readdirSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { endedRuns, forgetEnded, liveRuns, type RunningFile } from '../lib/test-runs.js';
import { until, waiting } from '../lib/until.js';
import { CHECKOUT, startHeldRun } from './fixture-run/start.js';
import { freshPlaces } from '../lib/fresh-places.js';

const aPlace = freshPlaces('test-runs-');

const runningIn = (runs: string, pid: number): RunningFile | undefined => {
  const run = liveRuns(runs).find((one) => one.pid === pid);
  return run ? Object.values(run.files)[0] : undefined;
};

describe('the status every test run keeps while it runs', () => {
  it('names the run\'s checkout and workspace, the file and test running, and the last line it said, and is gone once the run ends', async () => {
    const runs = aPlace();
    const run = startHeldRun(runs);
    const inTest = await until('the held run to show its held test and what it said', async () => {
      const file = runningIn(runs, run.pid);
      return file?.doing === 'a held run › says a line and is held' && file.lastLine === 'the line it said last' ? file : waiting(JSON.stringify(file ?? 'no status for it'));
    }, run.stopped);
    expect(liveRuns(runs).find((one) => one.pid === run.pid)).toMatchObject({ checkout: CHECKOUT, workspace: 'tests/tiers/fixture-run' });
    expect(inTest.file).toBe('tests/tiers/fixture-run/run.held.ts');

    run.release('test');
    const inHook = await until('the held run to show its afterAll and what it said there', async () => {
      const file = runningIn(runs, run.pid);
      return file?.doing === 'afterAll' && file.lastLine?.startsWith('still waiting') ? file : waiting(JSON.stringify(file ?? 'no status for it'));
    }, run.stopped);
    expect(inHook.lastLine).toBe('still waiting for the fixture to be let go (it is held)');

    run.release('after');
    expect(await run.ended).toBe(0);
    expect(readdirSync(runs)).toEqual([]);
  });

  it('carries the group of whoever started the run, so they can watch only their own, with how far its layer has come, kept for them once it ends', async () => {
    const runs = aPlace();
    const run = startHeldRun(runs, { KOALA_TEST_GROUP: 'gather-1' });
    const status = await until('the grouped run to be live', async () => liveRuns(runs).find((one) => one.pid === run.pid) ?? waiting(`live: ${liveRuns(runs).map((one) => one.pid).join(', ') || 'none'}`), run.stopped);
    expect(status.group).toBe('gather-1');
    expect(status.layers).toEqual({ integration: { files: 1, done: 0, failed: 0, startedAt: expect.any(Number), areas: { tiers: { files: 1, done: 0 } } } });
    run.release('test');
    run.release('after');
    expect(await run.ended).toBe(0);
    const ended = endedRuns(runs, 'gather-1');
    expect(ended.map((one) => one.layers?.integration)).toEqual([{ files: 1, done: 1, failed: 0, startedAt: expect.any(Number), endedAt: expect.any(Number), areas: { tiers: { files: 1, done: 1 } } }]);
    expect(endedRuns(runs, 'gather-2')).toEqual([]);
    forgetEnded(runs, 'gather-1');
    expect(readdirSync(runs)).toEqual([]);
  });
});
