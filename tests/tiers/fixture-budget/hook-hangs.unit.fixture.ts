import { beforeAll, describe, expect, it } from 'vitest';

beforeAll(async () => {
  await new Promise(() => undefined);
});

describe('a file whose setup never ends', () => {
  it('never gets to run', () => {
    expect(true).toBe(true);
  });
});
