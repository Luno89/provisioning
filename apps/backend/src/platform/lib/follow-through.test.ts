import { describe, expect, it, vi } from 'vitest';
import { DependencyStates } from '../services/DependencyStates.js';
import { followThrough } from './follow-through.js';

const quiet = () => undefined;
const mongoGone = (): Error => Object.assign(new Error('connection refused'), { name: 'MongoNetworkError' });
const temporalGone = (): Error => Object.assign(new Error('14 UNAVAILABLE: connection refused'), { code: 14 });

function waitingSaid(): { log: (line: string) => void; said: Promise<void> } {
  let heard!: () => void;
  const said = new Promise<void>((done) => { heard = done; });
  return { log: (line) => { if (line.includes('answers again')) heard(); }, said };
}

function waits() {
  return new DependencyStates({ process: 'backend', described: ['mongo', 'temporal'], log: quiet });
}

describe('following work through to its written state', () => {
  it('waits for the database to answer again after a settle that failed on it, then settles, and never records it failed', async () => {
    const states = waits();
    const settle = vi.fn<() => Promise<void>>().mockRejectedValueOnce(mongoGone()).mockResolvedValue(undefined);
    const failed = vi.fn<(why: string) => Promise<void>>(async () => undefined);
    let done = false;
    const { log, said } = waitingSaid();
    const following = followThrough(settle, { what: 'the deploy of shop', waits: states, failed, log }).then(() => { done = true; });
    await said;
    expect(states.stateOf('mongo').state).toBe('down');
    expect(done).toBe(false);
    expect(settle).toHaveBeenCalledTimes(1);

    states.answered('mongo');
    await following;
    expect(settle).toHaveBeenCalledTimes(2);
    expect(failed).not.toHaveBeenCalled();
    states.stop();
  });

  it('waits for Temporal on a failure the follower named as Temporal\'s', async () => {
    const states = waits();
    const settle = vi.fn<() => Promise<void>>().mockImplementationOnce(async () => { throw states.failed('temporal', temporalGone()); }).mockResolvedValue(undefined);
    const { log, said } = waitingSaid();
    const following = followThrough(settle, { what: 'the build', waits: states, failed: async () => undefined, log });
    await said;
    expect(states.stateOf('temporal').state).toBe('down');
    states.answered('temporal');
    await following;
    expect(settle).toHaveBeenCalledTimes(2);
    states.stop();
  });

  it('records a final failure as failed with why, so the person sees it', async () => {
    const states = waits();
    const failed = vi.fn<(why: string) => Promise<void>>(async () => undefined);
    await followThrough(async () => { throw new TypeError('the record has no owner'); }, { what: 'the deploy of shop', waits: states, failed, log: quiet });
    expect(failed).toHaveBeenCalledWith('Koala could not record how the deploy of shop ended: the record has no owner');
    states.stop();
  });

  it('writes failed once the database answers when writing it failed on the database', async () => {
    const states = waits();
    const failed = vi.fn<(why: string) => Promise<void>>().mockRejectedValueOnce(mongoGone()).mockResolvedValue(undefined);
    const { log, said } = waitingSaid();
    const following = followThrough(async () => { throw new TypeError('no owner'); }, { what: 'the build', waits: states, failed, log });
    await said;
    states.answered('mongo');
    await following;
    expect(failed).toHaveBeenCalledTimes(2);
    states.stop();
  });

  it('takes a temporary failure that names no dependency, or one met with no dependency states, as final with why', async () => {
    const states = waits();
    const failed = vi.fn<(why: string) => Promise<void>>(async () => undefined);
    await followThrough(async () => { throw Object.assign(new Error('socket hang up'), { code: 'ECONNRESET' }); }, { what: 'the check run', waits: states, failed, log: quiet });
    await followThrough(async () => { throw mongoGone(); }, { what: 'the check run', waits: undefined, failed, log: quiet });
    expect(failed.mock.calls.map(([why]) => why)).toEqual([
      'Koala could not record how the check run ended: socket hang up',
      'Koala could not record how the check run ended: connection refused',
    ]);
    states.stop();
  });

  it('stops following when the process stops, writing nothing', async () => {
    const states = waits();
    const stopping = new AbortController();
    const failed = vi.fn<(why: string) => Promise<void>>(async () => undefined);
    const { log, said } = waitingSaid();
    const following = followThrough(async () => { throw mongoGone(); }, { what: 'the build', waits: states, signal: stopping.signal, failed, log });
    await said;
    stopping.abort(new Error('the backend stops'));
    await following;
    expect(failed).not.toHaveBeenCalled();
    states.stop();
  });
});
