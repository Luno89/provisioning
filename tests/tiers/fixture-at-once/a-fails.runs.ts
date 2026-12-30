import { appendFileSync } from 'node:fs';
import { expect, it } from 'vitest';

it('fails on what it expected', () => {
  appendFileSync(process.env.FIXTURE_ORDER_IN!, 'a-fails\n');
  expect(process.env.FIXTURE_PASSES).toBe('1');
});
