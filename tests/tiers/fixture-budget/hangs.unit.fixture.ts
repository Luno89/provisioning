import { describe, expect, it } from 'vitest';

describe('a test that never ends', () => {
  it('waits for something that never comes', async () => {
    await new Promise(() => undefined);
    expect(true).toBe(true);
  });
});
