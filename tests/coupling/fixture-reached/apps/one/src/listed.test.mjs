import { appendFileSync } from 'node:fs';
import { expect, it } from 'vitest';

it('says that it ran', () => {
  appendFileSync(process.env.FIXTURE_RAN, 'listed\n');
  expect(1).toBe(1);
});
