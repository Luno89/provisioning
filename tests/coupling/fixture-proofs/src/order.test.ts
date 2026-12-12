import { expect, it } from 'vitest';
import { orderTotal } from './order.js';

it('prices an order', () => {
  expect(orderTotal(2)).toBe(12);
});
