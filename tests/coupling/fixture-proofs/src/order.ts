import { priceOf } from './price.js';

export function orderTotal(count: number): number {
  return priceOf(count) * 2;
}
