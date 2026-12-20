import { describe, expect, it } from 'vitest';
import { linearPattern } from '@koala/engine-core/linear-patterns';
import { BUILT_IN_SCENARIOS } from './scenarios.js';

function patternsIn(value: unknown, under: string | undefined, found: string[]): string[] {
  if (typeof value === 'string') {
    if (under === 'matches' || under === 'contentPattern' || under === 'when.asked' || under === 'when.system' || under === 'when.said') found.push(value);
    return found;
  }
  if (Array.isArray(value)) {
    for (const item of value) patternsIn(item, under, found);
    return found;
  }
  if (value && typeof value === 'object') {
    for (const [key, item] of Object.entries(value)) patternsIn(item, under === 'when' ? `when.${key}` : key, found);
  }
  return found;
}

describe('the patterns a shipped check carries', () => {
  it('all run on RE2', () => {
    const patterns = patternsIn(BUILT_IN_SCENARIOS, undefined, []);
    expect(patterns.length).toBeGreaterThan(20);
    const refused = patterns.filter((pattern) => { try { linearPattern(pattern); return false; } catch { return true; } });
    expect(refused).toEqual([]);
  });
});
