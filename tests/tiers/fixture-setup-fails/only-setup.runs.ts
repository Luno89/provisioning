import { describe, expect, it } from 'vitest';

describe('a file whose own tests pass', () => {
  it('passes', () => {
    expect(1).toBe(1);
  });
});
