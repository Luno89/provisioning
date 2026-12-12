import { execFileSync } from 'node:child_process';
import { expect, it } from 'vitest';
import { priceOf } from './price.js';

it('starts a program, so its run reached outside its process', () => {
  execFileSync('true');
  expect(priceOf(1)).toBe(3);
});
