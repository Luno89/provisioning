import { describe, expect, it } from 'vitest';
import { failedNow, muchSlower, slowSaid } from './at-once.js';

describe('what a long run says the moment it happens', () => {
  it('names a file that failed with why and the one command that runs it alone', () => {
    expect(failedNow('tests/coupling/shell-trace.integration.test.ts', ['traces a script > names it: expected 1 to be 2\n    at tests/x.ts:1:1'])).toEqual([
      '✗ failed just now: tests/coupling/shell-trace.integration.test.ts',
      '    traces a script > names it: expected 1 to be 2',
      '    run it alone: cd apps/backend && npx vitest run --project integration ../../tests/coupling/shell-trace.integration.test.ts',
    ]);
  });

  it('names what took far past its usual time, by the record\'s own measure of slower', () => {
    expect(muchSlower('tests/a.test.ts', 64.7 * 60, { seconds: 66, runs: 5 })).toBe('tests/a.test.ts took 64.7 min, usually 66 s over its last 5 runs');
    expect(muchSlower('tests/a.test.ts', 120, { seconds: 66, runs: 5 })).toBeUndefined();
    expect(muchSlower('tests/a.test.ts', 600, { seconds: 500, runs: 5 })).toBeUndefined();
    expect(muchSlower('tests/a.test.ts', 6000, undefined)).toBeUndefined();
    expect(slowSaid('x')).toBe('‼ much slower than usual: x');
  });
});
