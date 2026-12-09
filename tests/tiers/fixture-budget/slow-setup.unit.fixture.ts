import { beforeAll, describe, expect, it } from 'vitest';

const work = (milliseconds: number): void => {
  const until = Date.now() + milliseconds;
  while (Date.now() < until) continue;
};

beforeAll(() => work(1_500));

describe('a file whose shared setup is slow', () => {
  it('runs quickly once it is set up', () => {
    expect(true).toBe(true);
  });
});
