import { beforeEach, describe, expect, it, vi } from 'vitest';
import { any, mock, type MockProxy } from 'vitest-mock-extended';
import { RADIANCE_IMAGE, TABBYAPI_IMAGE, VLLM_IMAGE, VLLM_ROCM_IMAGE } from '../../platform/index.js';
import { MemoryModelsStore } from '../testing/memory-store.js';
import type { ChatTemplates } from './ChatTemplates.js';
import { ToolCallParsers, type ImageParserProbe } from './ToolCallParsers.js';

let store: MemoryModelsStore;
let templates: MockProxy<ChatTemplates>;
let probeImage: MockProxy<ImageParserProbe>;
let savedToken: ReturnType<typeof vi.fn<(ownerId: string | undefined) => Promise<string | undefined>>>;
let parsers: ToolCallParsers;
let tick = 0;

beforeEach(async () => {
  tick = 0;
  store = new MemoryModelsStore();
  await store.saveImageToolParsers({ image: VLLM_IMAGE, appType: 'vllm', parsers: ['hermes', 'mistral', 'pythonic', 'qwen3_coder'], source: 'pinned', discoveredAt: '2026-12-16T00:00:00.000Z' });
  await store.saveImageToolParsers({ image: VLLM_ROCM_IMAGE, appType: 'vllm', parsers: ['hermes', 'qwen3_coder'], source: 'pinned', discoveredAt: '2026-12-16T00:00:00.000Z' });
  await store.saveImageToolParsers({ image: TABBYAPI_IMAGE, appType: 'tabbyapi', parsers: ['mistral', 'qwen3_coder'], source: 'pinned', discoveredAt: '2026-12-16T00:00:00.000Z' });
  await store.saveImageToolParsers({ image: RADIANCE_IMAGE, appType: 'radiance', parsers: [], source: 'pinned', discoveredAt: '2026-12-16T00:00:00.000Z' });

  templates = mock<ChatTemplates>();
  templates.readSources.calledWith('Qwen/Qwen3-8B', any()).mockResolvedValue({
    card: undefined,
    chat: { template: '... <tool_call>{"name": <function-name>, "arguments": <args-json-object>}</tool_call>' },
    hfRevision: 'rev-qwen',
  });
  templates.readSources.calledWith('org/card-declared', any()).mockResolvedValue({
    card: 'Run with `vllm serve org/card-declared --enable-auto-tool-choice --tool-call-parser qwen3_coder`',
    chat: { template: '... <tool_call>{"name": <function-name>, "arguments": <args-json-object>}</tool_call>' },
    hfRevision: 'rev-card',
  });
  templates.readSources.calledWith('org/unsupported-card', any()).mockResolvedValue({
    card: 'Use `--tool-call-parser future_parser_99`',
    chat: { template: '... <tool_call>{"name": <function-name>, "arguments": <args-json-object>}</tool_call>' },
    hfRevision: 'rev-future',
  });
  templates.readSources.calledWith('mistralai/Mistral-7B-Instruct-v0.3', any()).mockResolvedValue({
    card: undefined,
    chat: { template: '[TOOL_CALLS] [' },
    hfRevision: 'rev-mistral',
  });
  templates.readSources.calledWith('someone/their-own-model', any()).mockResolvedValue({
    card: undefined,
    chat: { template: '{{ messages }}' },
    hfRevision: 'rev-own',
  });

  probeImage = mock<ImageParserProbe>();
  probeImage.read.calledWith('vllm/vllm-openai:v0.8.0', 'vllm').mockResolvedValue(['hermes', 'mistral']);
  savedToken = vi.fn(async (ownerId: string | undefined) => (ownerId === 'ann' ? 'hf_saved' : undefined));
  parsers = new ToolCallParsers({
    store,
    templates,
    savedToken,
    probeImage,
    now: () => `2026-12-16T15:00:0${tick++}.000Z`,
  });
});

describe('the parsers per server image', () => {
  it('lists only the parsers registered for the requested image, never mixing images', async () => {
    expect((await parsers.list({ appType: 'vllm', vendor: 'nvidia' })).map((row) => row.parser)).toEqual(['hermes', 'mistral', 'pythonic', 'qwen3_coder']);
    expect((await parsers.list({ appType: 'vllm', vendor: 'amd' })).map((row) => row.parser)).toEqual(['hermes', 'qwen3_coder']);
    expect((await parsers.list({ appType: 'tabbyapi' })).map((row) => row.parser)).toEqual(['mistral', 'qwen3_coder']);
    expect(await parsers.list({ appType: 'radiance' })).toEqual([]);
  });

  it('probes a custom image once and caches its parser list in the store', async () => {
    expect((await parsers.list({ appType: 'vllm', webTag: 'v0.8.0' })).map((row) => row.parser)).toEqual(['hermes', 'mistral']);
    expect((await parsers.list({ appType: 'vllm', webTag: 'v0.8.0' })).map((row) => row.parser)).toEqual(['hermes', 'mistral']);
    expect(probeImage.read).toHaveBeenCalledTimes(1);
    expect(await store.getImageToolParsers('vllm/vllm-openai:v0.8.0')).toMatchObject({ parsers: ['hermes', 'mistral'], source: 'probed' });
  });

  it('refuses an uncached custom image when no probe is configured, never silently falling back to the pinned list', async () => {
    const withoutProbe = new ToolCallParsers({ store, templates, savedToken });
    await expect(withoutProbe.list({ appType: 'vllm', webTag: 'v0.8.0' })).rejects.toThrow(/vllm\/vllm-openai:v0\.8\.0/);
  });
});

describe('per-model parser resolution, caching and Look again refresh', () => {
  it('prefers the model card over the chat template, caches the lookup in Mongo, and skips Hugging Face on repeat picks', async () => {
    const first = await parsers.pick('org/card-declared', { ownerId: 'bob' });
    expect(first).toMatchObject({
      parser: 'qwen3_coder',
      source: 'card',
      sourceLabel: 'from the model\'s card',
      hfRevision: 'rev-card',
      cached: false,
      image: VLLM_IMAGE,
    });
    const second = await parsers.pick('org/card-declared', { ownerId: 'bob' });
    expect(second).toMatchObject({
      parser: 'qwen3_coder',
      source: 'card',
      sourceLabel: 'from the model\'s card',
      hfRevision: 'rev-card',
      cached: true,
    });
    expect(templates.readSources).toHaveBeenCalledTimes(1);
  });

  it('re-fetches from Hugging Face and updates the cache when Look again (refresh: true) is asked', async () => {
    await parsers.pick('org/card-declared', { ownerId: 'bob' });
    templates.readSources.calledWith('org/card-declared', any()).mockResolvedValue({
      card: 'Now use `--tool-call-parser hermes`',
      chat: { template: '{{ messages }}' },
      hfRevision: 'rev-card-2',
    });
    const refreshed = await parsers.pick('org/card-declared', { ownerId: 'bob', refresh: true });
    expect(refreshed).toMatchObject({
      parser: 'hermes',
      source: 'card',
      hfRevision: 'rev-card-2',
      cached: false,
    });
    expect(templates.readSources).toHaveBeenCalledTimes(2);
    const cachedAfter = await parsers.pick('org/card-declared', { ownerId: 'bob' });
    expect(cachedAfter).toMatchObject({ parser: 'hermes', hfRevision: 'rev-card-2', cached: true });
    expect(templates.readSources).toHaveBeenCalledTimes(2);
  });

  it('reports an unsupported card parser plainly instead of silently accepting it', async () => {
    const result = await parsers.pick('org/unsupported-card', { ownerId: 'bob' });
    expect(result).toMatchObject({
      source: 'ask',
      unsupportedFromCard: ['future_parser_99'],
      cached: false,
    });
    expect('problem' in result && result.problem).toContain('future_parser_99');
  });

  it('scopes authenticated lookups by owner and token so gated models never leak across callers', async () => {
    templates.readSources.calledWith('meta-llama/Gated', any()).mockImplementation(async (_model, options) => (
      options.token === 'hf_saved'
        ? { card: 'Use --tool-call-parser mistral', chat: { none: true }, hfRevision: 'rev-gated' }
        : { problem: 'gated' }
    ));

    expect(await parsers.pick('meta-llama/Gated', { ownerId: 'ann' })).toMatchObject({ parser: 'mistral', source: 'card', cached: false });
    expect(await parsers.pick('meta-llama/Gated', { ownerId: 'ann' })).toMatchObject({ parser: 'mistral', source: 'card', cached: true });
    expect(await parsers.pick('meta-llama/Gated', { ownerId: 'bob' })).toMatchObject({ source: 'ask', problem: 'gated' });
  });

  it('returns not-needed for Radiance without calling Hugging Face', async () => {
    const result = await parsers.pick('meta-llama/Llama-3.2-3B-Instruct', { ownerId: 'bob', appType: 'radiance' });
    expect(result).toMatchObject({ source: 'not-needed', image: RADIANCE_IMAGE, availableParsers: [] });
    expect(templates.readSources).not.toHaveBeenCalled();
  });

  it('stamps checkedAt with the current ISO time when no clock is injected', async () => {
    const withRealClock = new ToolCallParsers({ store, templates, savedToken, probeImage });
    const picked = await withRealClock.pick('org/card-declared', { ownerId: 'bob' });
    expect(picked.source).toBe('card');
    if (picked.source === 'card') expect(Number.isNaN(Date.parse(picked.checkedAt))).toBe(false);
  });
});

describe('a vLLM app\'s tool calling decision', () => {
  it('is on for a new app, choosing from card/template and validating explicit picks against the target image', async () => {
    expect(await parsers.decide({ vllmModel: 'Qwen/Qwen3-8B' }, { newApp: true, ownerId: 'ann' })).toEqual({ vllmToolCallingEnabled: true, vllmToolCallParser: 'hermes' });
    expect(await parsers.decide({ vllmModel: 'Qwen/Qwen3-8B', vllmGpuVendor: 'amd', vllmToolCallingEnabled: true, vllmToolCallParser: 'pythonic' }, { newApp: true, ownerId: 'ann' }))
      .toEqual({ problem: `pythonic is not supported by ${VLLM_ROCM_IMAGE}` });
    expect(await parsers.decide({ vllmModel: 'Qwen/Qwen3-8B', vllmToolCallingEnabled: true, vllmToolCallParser: 'pythonic' }, { newApp: true, ownerId: 'ann' }))
      .toEqual({ vllmToolCallingEnabled: true, vllmToolCallParser: 'pythonic' });
    expect(await parsers.decide({ vllmModel: 'Qwen/Qwen3-8B', vllmToolCallingEnabled: false }, { newApp: true, ownerId: 'ann' }))
      .toEqual({ vllmToolCallingEnabled: false });
    expect(await parsers.decide({ vllmModel: 'Qwen/Qwen3-8B' }, { newApp: false, ownerId: 'ann' }))
      .toEqual({ vllmToolCallingEnabled: false });
    expect(await parsers.decide({ vllmModel: 'someone/their-own-model' }, { newApp: true, ownerId: 'ann' })).toEqual({
      problem: 'someone/their-own-model\'s chat template has no tool call format Koala knows: pick a parser, or turn tool calling off',
    });
    expect(await parsers.decide({ vllmToolCallingEnabled: true }, { newApp: true, ownerId: 'ann' })).toEqual({ problem: 'Say which model vLLM serves' });
  });

  it('re-evaluates on app config changes for vLLM and ignores non-vLLM or unrelated patches', async () => {
    const app = { appType: 'vllm', vllmModel: 'Qwen/Qwen3-8B', vllmToolCallingEnabled: true, vllmToolCallParser: 'hermes' };
    expect(await parsers.change(app, {}, { ownerId: 'ann' })).toBeUndefined();
    expect(await parsers.change({ ...app, appType: 'tabbyapi' }, { vllmToolCallingEnabled: true }, { ownerId: 'ann' })).toBeUndefined();
    expect(await parsers.change(app, { vllmModel: 'mistralai/Mistral-7B-Instruct-v0.3', vllmToolCallParser: '' }, { ownerId: 'ann' }))
      .toEqual({ vllmToolCallingEnabled: true, vllmToolCallParser: 'mistral' });
  });
});
