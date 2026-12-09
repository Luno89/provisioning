import { afterAll, beforeAll, describe, expect, it } from 'vitest';

describe('a suite whose setup never ends', () => {
  beforeAll(async () => {
    await new Promise(() => undefined);
  });

  afterAll(() => undefined);

  it('never gets to run', () => {
    expect(true).toBe(true);
  });
});
