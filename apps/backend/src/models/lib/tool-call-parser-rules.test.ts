import { describe, expect, it } from 'vitest';
import { parsersForImageNames, TOOL_CALL_PARSER_RULES } from './tool-call-parser-rules.js';
import { linearPattern } from '../../platform/lib/linear-patterns.js';

describe('Koala\'s chat template rules and labels for tool call parsers', () => {
  it('declares every template regex and model-name regex as a valid RE2 pattern with a non-empty label and no duplicate parser names', () => {
    const seen = new Set<string>();
    for (const rule of TOOL_CALL_PARSER_RULES) {
      expect(seen.has(rule.parser), rule.parser).toBe(false);
      seen.add(rule.parser);
      expect(rule.label.trim().length, rule.parser).toBeGreaterThan(0);
      for (const marker of rule.template) {
        if ('matches' in marker) expect(() => linearPattern(marker.matches, { ignoreCase: false })).not.toThrow();
        else expect(marker.contains.length).toBeGreaterThan(0);
      }
      for (const name of rule.names) expect(() => linearPattern(name, { ignoreCase: true })).not.toThrow();
    }
  });

  it('scopes choices strictly to the parser names the server image supports, keeping unknown parsers from newer images', () => {
    const rows = parsersForImageNames(['hermes', 'brand_new_v2']);
    expect(rows.map((row) => row.parser)).toEqual(['hermes', 'brand_new_v2']);
    expect(rows[0]?.label).toBe('Hermes, Qwen 2.5, QwQ, Qwen 3');
    expect(rows[0]?.template.length).toBeGreaterThan(0);
    expect(rows[1]).toEqual({ parser: 'brand_new_v2', label: 'brand_new_v2', template: [], names: [], shipped: false });
  });
});
