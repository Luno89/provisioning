import { beforeEach, describe, expect, it } from 'vitest';

const work = (milliseconds: number): void => {
  const until = Date.now() + milliseconds;
  while (Date.now() < until) continue;
};

describe('a test that passes slowly', () => {
  beforeEach(() => work(700));

  it('works past its budget before it ends', () => {
    work(700);
    expect(true).toBe(true);
  });
});
