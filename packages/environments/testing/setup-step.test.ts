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

  it('lets every teardown after a failed one run, as vitest tears down until one throws, and fails at the last with every failure', async () => {
    const tornDown: string[] = [];
    const layer = [
      namedSetup<undefined, () => Promise<void>>('this run\'s world', () => async () => { tornDown.push('world'); }),
      namedSetup<undefined, () => Promise<void>>('Mongo, the layer\'s own', () => async () => { tornDown.push('mongo'); }),
      namedSetup<undefined, () => Promise<void>>('k3s, shared by the layer', () => () => { throw new Error('the k3s container would not stop'); }),
      namedSetup<undefined, () => Promise<void>>('Caddy, shared by the layer', () => () => { throw new Error('the Caddy container would not stop'); }),
    ];
    const teardowns: (() => Promise<void>)[] = [];
    for (const setup of layer) teardowns.push(await setup(undefined));
    const failed = await failureOf(async () => { for (const teardown of teardowns.reverse()) await teardown(); });
    expect(tornDown).toEqual(['mongo', 'world']);
    expect(isSetupFailure(failed)).toBe(true);
    expect((failed as Error).message).toBe('2 teardowns of the layer failed, after every other teardown ran: Caddy, shared by the layer: the Caddy container would not stop; k3s, shared by the layer: the k3s container would not stop');
  });
});
