import { describe, expect, it } from 'vitest';
import { imageParserProbeCommand, parseProbedToolParsers } from './image-parser-probe.js';

describe('probing a server image for its registered tool call parsers', () => {
  it('builds a Python inspection command for vLLM and TabbyAPI, and none for Radiance', () => {
    const vllm = imageParserProbeCommand('vllm');
    expect(vllm).toBeDefined();
    expect(vllm?.[0]).toBe('python3');
    expect(vllm?.[2]).toContain('ToolParserManager');

    const tabby = imageParserProbeCommand('tabbyapi');
    expect(tabby).toBeDefined();
    expect(tabby?.[0]).toBe('python3');

    expect(imageParserProbeCommand('radiance')).toBeUndefined();
  });

  it('parses the JSON array printed on the last line, ignoring startup banner lines', () => {
    const stdout = [
      'INFO: initializing vllm runtime',
      '["hermes", "mistral", "hermes", "qwen3_coder"]',
    ].join('\n');
    expect(parseProbedToolParsers(stdout, 'vllm/vllm-openai:v0.9.0')).toEqual(['hermes', 'mistral', 'qwen3_coder']);
  });

  it('rejects output that is not a JSON list of parser names, naming the image', () => {
    expect(() => parseProbedToolParsers('not json at all', 'vllm/vllm-openai:custom')).toThrow(/vllm\/vllm-openai:custom/);
    expect(() => parseProbedToolParsers('{"parsers": []}', 'vllm/vllm-openai:custom')).toThrow(/vllm\/vllm-openai:custom/);
    expect(() => parseProbedToolParsers('[123]', 'vllm/vllm-openai:custom')).toThrow(/vllm\/vllm-openai:custom/);
  });
});
