import { describe, expect, it } from 'vitest';
import { asSetup, isSetupFailure, SetupFailed } from './setup-failed.js';

describe('a failure of the layer\'s setup', () => {
  it('is marked as the setup\'s, keeping the error it was, its message and where it was thrown', async () => {
    const thrown = new Error('wiping it failed');
    const caught: unknown = await asSetup(() => { throw thrown; }).then(() => undefined, (err: unknown) => err);
    expect(caught).toBe(thrown);
    expect(isSetupFailure(caught)).toBe(true);
    expect((caught as Error).message).toBe('wiping it failed');
  });

  it('is told apart from a test\'s own failure after it crossed from a worker as a plain object', () => {
    expect(isSetupFailure(JSON.parse(JSON.stringify({ ...new SetupFailed('graph was not built'), message: 'graph was not built' })))).toBe(true);
    expect(isSetupFailure(new Error('expected 2 to be 3'))).toBe(false);
    expect(isSetupFailure({ message: 'the setup failed' })).toBe(false);
    expect(isSetupFailure(undefined)).toBe(false);
  });

  it('passes on what the setup made when it did not fail', async () => {
    expect(await asSetup(() => 'made')).toBe('made');
  });

  it('marks a thrown value that is no error as an error of its own saying what was thrown', async () => {
    const caught: unknown = await asSetup(() => Promise.reject(Object.assign(Object.create(null) as object, { toString: () => 'refused' }))).then(() => undefined, (err: unknown) => err);
    expect(isSetupFailure(caught)).toBe(true);
    expect((caught as Error).message).toBe('refused');
  });
});
