import { describe, expect, it, vi } from 'vitest';
import { failedStep } from './failed-step.js';

describe('a setup step that fails', () => {
  it('says which step failed and why, then stops with code 1, so its Job fails with the reason in its log', () => {
    const said = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const codes: number[] = [];
    try {
      failedStep('seed', (code) => { codes.push(code); })(new Error('connect ECONNREFUSED 127.0.0.1:27017'));
      expect(said).toHaveBeenCalledWith('[seed] failed:', new Error('connect ECONNREFUSED 127.0.0.1:27017'));
      expect(codes).toEqual([1]);
    } finally {
      said.mockRestore();
    }
  });
});
