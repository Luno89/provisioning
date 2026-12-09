import { describe, expect, it } from 'vitest';

describe('a file behind a setup that never ends', () => {
  it('never runs', () => {
    expect(true).toBe(true);
  });
});
