import { canonicalJson } from '@koala/engine-core/canonical';

const leftOut = new Set(['createdAt', 'updatedAt']);

export function sameSeededRow(stored: unknown, desired: unknown): boolean {
  return canonicalJson(stored, { leftOut }) === canonicalJson(desired, { leftOut });
}
