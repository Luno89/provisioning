import { appendFileSync } from 'node:fs';
import { expect, it } from 'vitest';

it('says that it ran, and fails', () => {
  appendFileSync(process.env.FIXTURE_RAN, 'breaks\n');
  expect(1).toBe(2);
});
