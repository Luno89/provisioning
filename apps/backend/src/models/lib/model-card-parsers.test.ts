import { describe, expect, it } from 'vitest';
import { cardParsersIn } from './model-card-parsers.js';

describe('extracting declared tool call parsers from a Hugging Face model card', () => {
  it('reads --tool-call-parser flags with spaces, equals signs, quotes, or backticks for vLLM', () => {
    expect(cardParsersIn('```bash\nvllm serve Qwen/Qwen3-8B --enable-auto-tool-choice --tool-call-parser hermes\n```', 'vllm')).toEqual(['hermes']);
    expect(cardParsersIn('Run with `--tool-call-parser=qwen3_coder` for tool calling.', 'vllm')).toEqual(['qwen3_coder']);
    expect(cardParsersIn('vllm serve org/model --tool-call-parser "granite-20b-fc"', 'vllm')).toEqual(['granite-20b-fc']);
    expect(cardParsersIn("vllm serve org/model --tool-call-parser 'deepseek_v31'", 'vllm')).toEqual(['deepseek_v31']);
  });

  it('reads yaml/json/key-value tool_call_parser declarations for vLLM', () => {
    expect(cardParsersIn('tool_call_parser: llama3_json', 'vllm')).toEqual(['llama3_json']);
    expect(cardParsersIn('{"tool_call_parser": "minimax_m2"}', 'vllm')).toEqual(['minimax_m2']);
    expect(cardParsersIn('tool_call_parser=glm45', 'vllm')).toEqual(['glm45']);
  });

  it('deduplicates repeated mentions and ignores placeholder tokens', () => {
    const card = [
      'vllm serve org/m --tool-call-parser hermes',
      'Also works with --tool-call-parser=hermes',
      'Generic docs: --tool-call-parser <parser> or --tool-call-parser YOUR_PARSER',
    ].join('\n');
    expect(cardParsersIn(card, 'vllm')).toEqual(['hermes']);
  });

  it('returns multiple distinct parsers in order when the card lists more than one', () => {
    const card = 'Use --tool-call-parser qwen3_coder or --tool-call-parser hermes depending on release.';
    expect(cardParsersIn(card, 'vllm')).toEqual(['qwen3_coder', 'hermes']);
  });

  it('reads tool_format declarations for TabbyAPI and returns nothing for Radiance', () => {
    expect(cardParsersIn('In config.yml set `tool_format: qwen3_coder`', 'tabbyapi')).toEqual(['qwen3_coder']);
    expect(cardParsersIn('tabby --tool-format=mistral_old', 'tabbyapi')).toEqual(['mistral_old']);
    expect(cardParsersIn('vllm serve org/m --tool-call-parser hermes', 'radiance')).toEqual([]);
  });

  it('returns an empty list when the card mentions no tool parser', () => {
    expect(cardParsersIn('# My Model\nA helpful assistant.', 'vllm')).toEqual([]);
    expect(cardParsersIn('', 'tabbyapi')).toEqual([]);
  });
});
