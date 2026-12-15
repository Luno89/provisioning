import { describe, expect, it } from 'vitest';
import { isSetupFailure } from '@koala/provision/testing/setup-failed';
import { namedSetup } from './setup-step.js';

const failureOf = (run: () => Promise<unknown>): Promise<unknown> => run().then(() => { throw new Error('the setup did not fail'); }, (err: unknown) => err);

describe('a layer\'s global setup, named', () => {
  it('fails as the setup\'s own failure when setting up throws, with what it threw', async () => {
    const setup = namedSetup('Mongo, the layer\'s own', () => { throw new Error('mongod would not start'); });
    const failed = await failureOf(() => setup(undefined));
    expect(isSetupFailure(failed)).toBe(true);
    expect((failed as Error).message).toBe('mongod would not start');
  });

  it('fails as the setup\'s own failure when its teardown throws', async () => {
    const setup = namedSetup<undefined, () => Promise<void>>('Mongo, the layer\'s own', () => () => { throw new Error('mongod would not stop'); });
    const teardown = await setup(undefined);
    const failed = await failureOf(() => teardown());
    expect(isSetupFailure(failed)).toBe(true);
    expect((failed as Error).message).toBe('mongod would not stop');
  });
});
