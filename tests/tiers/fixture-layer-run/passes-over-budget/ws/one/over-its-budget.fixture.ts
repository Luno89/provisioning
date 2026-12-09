import { describe, expect, it } from 'vitest';

describe('a layer that takes past its budget and under twice it', () => {
  it.each(Array.from({ length: 9 }, (_, at) => at))('takes most of a second, number %i', async () => {
    await new Promise((done) => setTimeout(done, 700));
    expect(true).toBe(true);
  });
});
