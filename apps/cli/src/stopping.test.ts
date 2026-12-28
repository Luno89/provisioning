import { EventEmitter } from 'node:events';
import { describe, expect, it } from 'vitest';
import { SignInStopped, stoppedByPerson, unlessStopped } from './stopping.js';

describe('a sign-in the person can stop', () => {
  it.each(['SIGINT', 'SIGTERM'])('ends with why once the person stops it (%s), and a second one is the program\'s own to end by', async (signal) => {
    const program = new EventEmitter();
    const ended = stoppedByPerson((stopped) => unlessStopped(stopped, new Promise(() => undefined)), program);
    expect(program.listenerCount(signal)).toBe(1);
    program.emit(signal);
    expect(program.listenerCount(signal)).toBe(0);
    await expect(ended).rejects.toBeInstanceOf(SignInStopped);
  });

  it('gives what the sign-in gave, and leaves Ctrl-C as it was for what comes after', async () => {
    const program = new EventEmitter();
    expect(await stoppedByPerson((stopped) => unlessStopped(stopped, Promise.resolve('tokens')), program)).toBe('tokens');
    expect(program.eventNames()).toEqual([]);
  });

  it('starts nothing new once it was stopped', async () => {
    const stopped = AbortSignal.abort(new SignInStopped());
    await expect(unlessStopped(stopped, new Promise(() => undefined))).rejects.toThrow('you stopped the sign-in');
  });
});
