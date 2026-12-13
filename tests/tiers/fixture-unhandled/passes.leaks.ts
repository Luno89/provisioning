import { describe, expect, it } from 'vitest';

describe('a run whose tests pass', () => {
  it('leaves a rejection nobody handles', () => {
    void Promise.reject(new Error('System limit for number of file watchers reached'));
    expect(2).toBe(2);
  });
});
