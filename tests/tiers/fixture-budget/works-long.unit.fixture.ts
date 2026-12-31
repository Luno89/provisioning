import { describe, expect, it } from 'vitest';

describe('a test that works far past its record', () => {
  it('burns the processor for longer than a flat test would be left', () => {
    const until = performance.now() + 17_000;
    let turns = 0;
    while (performance.now() < until) turns += Math.sqrt(turns + 1) > 0 ? 1 : 0;
    expect(turns).toBeGreaterThan(0);
  });
});
