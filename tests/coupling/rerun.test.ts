import { describe, expect, it } from 'vitest';
import { testFilesIn } from './rerun.js';

describe('the tier test files the plan chooses among', () => {
  it('holds every folder of the repository\'s own tests the backend\'s config runs, so a changed test file there reaches itself', () => {
    const own = ['tests/lib/gates.test.ts', 'tests/lint/polling.test.ts', 'tests/copies/rules.test.ts', 'tests/root-steps/k3s.container.test.ts', 'apps/backend/src/a/a.test.ts'];
    const others = ['tests/coupling/fixture-proofs/src/order.test.ts', 'tests/release-live.ts', 'docs/a.test.ts'];
    expect(testFilesIn(Object.fromEntries([...own, ...others].map((file) => [file, 'hash'])))).toEqual(own);
  });
});
