import { describe, expect, it } from 'vitest';
import { SetupFailed } from '@koala/provision/testing/setup-failed';

const graph = (): string => {
  throw new SetupFailed('the repository\'s trace graph was not built for this run');
};

describe('a file the layer set up without what it reads', () => {
  it('reads what the layer never built', () => {
    expect(graph()).toBe('a graph');
  });
});
