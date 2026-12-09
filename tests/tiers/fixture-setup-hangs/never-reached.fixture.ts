import { expect, it } from 'vitest';

it('never runs, since its layer\'s setup never ends', () => {
  expect(true).toBe(true);
});
