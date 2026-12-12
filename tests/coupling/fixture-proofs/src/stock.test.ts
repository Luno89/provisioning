import { expect, it } from 'vitest';
import { inStock } from './stock.js';

it('fails on purpose, so its run proves nothing', () => {
  expect(inStock('tea')).toBe(false);
});
