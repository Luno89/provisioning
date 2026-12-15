import { describe, expect, it } from 'vitest';

describe('a file that fails on its own', () => {
  it('fails on what it expected', () => {
    expect(2).toBe(3);
  });
});
