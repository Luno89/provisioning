import { appendFileSync } from 'node:fs';
import { expect, it } from 'vitest';

it('says that it ran, which no run of the listed files does', () => {
  appendFileSync(process.env.FIXTURE_RAN, 'unlisted\n');
  expect(1).toBe(1);
});
