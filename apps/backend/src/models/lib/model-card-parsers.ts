import type { ModelServerAppType } from '../../platform/index.js';
import { linearPattern, type LinearPattern } from '../../platform/lib/linear-patterns.js';

const VLLM_CARD_PATTERNS: readonly LinearPattern[] = [
  linearPattern('--tool-call-parser(?:\\s+|=)[\'"`]?([a-z0-9][a-z0-9_-]*)[\'"`]?', { ignoreCase: true }),
  linearPattern('["\']?tool_call_parser["\']?\\s*[:=]\\s*[\'"`]?([a-z0-9][a-z0-9_-]*)[\'"`]?', { ignoreCase: true }),
];

const TABBY_CARD_PATTERNS: readonly LinearPattern[] = [
  linearPattern('--tool-format(?:\\s+|=)[\'"`]?([a-z0-9][a-z0-9_-]*)[\'"`]?', { ignoreCase: true }),
  linearPattern('["\']?tool_format["\']?\\s*[:=]\\s*[\'"`]?([a-z0-9][a-z0-9_-]*)[\'"`]?', { ignoreCase: true }),
];

const PLACEHOLDERS = new Set(['parser', 'name', 'tool_call_parser', 'tool_format', 'your_parser', 'your-parser', 'auto', 'none', 'null', 'true', 'false']);

function matchesOf(card: string, patterns: readonly LinearPattern[]): string[] {
  const found: string[] = [];
  const seen = new Set<string>();
  for (const pattern of patterns) {
    const matcher = pattern.matcher(card);
    while (matcher.find()) {
      const value = (matcher.group(1) ?? '').trim();
      if (!value || PLACEHOLDERS.has(value.toLowerCase()) || seen.has(value)) continue;
      seen.add(value);
      found.push(value);
    }
  }
  return found;
}

export function cardParsersIn(card: string, appType: ModelServerAppType): string[] {
  if (!card.trim() || appType === 'radiance') return [];
  return matchesOf(card, appType === 'tabbyapi' ? TABBY_CARD_PATTERNS : VLLM_CARD_PATTERNS);
}
