import { countOf } from './count.js';

export function inStock(name: string): boolean {
  return countOf(name) > 0;
}
