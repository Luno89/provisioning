import { appendFileSync } from 'node:fs';
import { expect, it } from 'vitest';

it('says that it ran, which a run that failed below never does', () => {
  appendFileSync(process.env.FIXTURE_RAN, 'after\n');
  expect(1).toBe(1);
});
