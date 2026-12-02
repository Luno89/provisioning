import { describe, expect, it } from 'vitest';
import { CancelledFailure } from '@temporalio/common';
import { stoppedByItsRun } from './classified-failures.js';

const abortedWith = (reason: unknown): AbortSignal => { const stop = new AbortController(); stop.abort(reason); return stop.signal; };

describe('whether work was stopped by its run, or only its attempt is over', () => {
  it('is stopped when its run was stopped or cancelled', () => {
    expect(stoppedByItsRun(abortedWith('the run was stopped'))).toBe(true);
    expect(stoppedByItsRun(abortedWith(new CancelledFailure('CANCELLED')))).toBe(true);
  });

  it('is not stopped while nothing stopped it, nor when only its attempt is over, which the attempt run again takes up', () => {
    expect(stoppedByItsRun(undefined)).toBe(false);
    expect(stoppedByItsRun(new AbortController().signal)).toBe(false);
    for (const over of ['NOT_FOUND', 'TIMED_OUT', 'WORKER_SHUTDOWN']) expect(stoppedByItsRun(abortedWith(new CancelledFailure(over)))).toBe(false);
  });
});
