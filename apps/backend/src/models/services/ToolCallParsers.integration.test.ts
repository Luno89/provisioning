import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { testDatabase } from '../../platform/lib/test-database.js';
import type { Database } from '../../platform/lib/db-interface.js';
import { VLLM_IMAGE } from '../../platform/index.js';
import { startHuggingFaceStandIn, type HuggingFaceStandIn } from '../testing/hugging-face-stand-in.js';
import { chatTemplatesOverHttp, ChatTemplateUnread } from './ChatTemplates.js';
import { seedToolCallParsers } from './tool-call-parser-seed.js';
import { ToolCallParsers } from './ToolCallParsers.js';

let hf: HuggingFaceStandIn;
let db: Database;
let parsers: ToolCallParsers;

beforeAll(async () => {
  hf = await startHuggingFaceStandIn({
    'Qwen/Qwen2.5-0.5B-Instruct': { fixture: 'Qwen/Qwen2.5-0.5B-Instruct', as: 'tokenizer_config.json', revision: 'rev-qwen25' },
    'Qwen/Qwen3.6-27B': { fixture: 'Qwen/Qwen3.6-27B', revision: 'rev-qwen36' },
    'Qwen/Qwen3-Coder-30B-A3B-Instruct': { fixture: 'Qwen/Qwen3-Coder-30B-A3B-Instruct', revision: 'rev-coder' },
    'org/card-model': { card: 'vllm serve org/card-model --tool-call-parser qwen3_coder', fixture: 'Qwen/Qwen2.5-0.5B-Instruct', revision: 'rev-card-1' },
    'org/unsupported-card': { card: 'vllm serve org/unsupported-card --tool-call-parser brand_new_unsupported', revision: 'rev-unsup' },
    'meta-llama/Llama-3.2-3B-Instruct': { fixture: 'meta-llama/Llama-3.2-3B-Instruct', needsToken: 'hf_llama', revision: 'rev-llama' },
    'mistralai/Mistral-Small-3.2-24B-Instruct-2506': { revision: 'rev-small' },
    'mistralai/Mixtral-8x7B-Instruct-v0.1': { fixture: 'mistralai/Mixtral-8x7B-Instruct-v0.1', as: 'tokenizer_config.json', revision: 'rev-mixtral' },
    'someone/busy': { answers: 503 },
  });
  db = await testDatabase();
  await seedToolCallParsers(db.models);
  parsers = new ToolCallParsers({
    store: db.models,
    templates: chatTemplatesOverHttp(hf.url),
    savedToken: async (ownerId) => (ownerId === 'ann' ? 'hf_llama' : undefined),
  });
});

afterAll(async () => {
  await hf.close();
});

describe('the parser Koala picks, from pinned image parsers, model cards, chat templates and Mongo cache', () => {
  it.each([
    ['Qwen/Qwen2.5-0.5B-Instruct', 'hermes'],
    ['Qwen/Qwen3.6-27B', 'qwen3_coder'],
    ['Qwen/Qwen3-Coder-30B-A3B-Instruct', 'qwen3_xml'],
  ])('is, for %s, %s from its chat template', async (model, parser) => {
    expect(await parsers.pick(model, { ownerId: 'bob' })).toMatchObject({ parser, source: 'template', sourceLabel: 'from its chat template', cached: false });
  });

  it('prefers the model card over the chat template, caches in Mongo, and refreshes on Look again', async () => {
    const before = hf.asked.filter((ask) => ask.path.startsWith('/org/card-model/')).length;
    const first = await parsers.pick('org/card-model', { ownerId: 'bob' });
    expect(first).toMatchObject({ parser: 'qwen3_coder', source: 'card', sourceLabel: 'from the model\'s card', hfRevision: 'rev-card-1', cached: false });
    const afterFirst = hf.asked.filter((ask) => ask.path.startsWith('/org/card-model/')).length;
    expect(afterFirst).toBeGreaterThan(before);

    const second = await parsers.pick('org/card-model', { ownerId: 'bob' });
    expect(second).toMatchObject({ parser: 'qwen3_coder', source: 'card', hfRevision: 'rev-card-1', cached: true });
    expect(hf.asked.filter((ask) => ask.path.startsWith('/org/card-model/')).length).toBe(afterFirst);

    hf.set('org/card-model', { card: 'vllm serve org/card-model --tool-call-parser hermes', revision: 'rev-card-2' });
    const refreshed = await parsers.pick('org/card-model', { ownerId: 'bob', refresh: true });
    expect(refreshed).toMatchObject({ parser: 'hermes', source: 'card', hfRevision: 'rev-card-2', cached: false });
  });

  it('reports an unsupported card parser clearly instead of accepting it', async () => {
    const pick = await parsers.pick('org/unsupported-card', { ownerId: 'bob' });
    expect(pick).toMatchObject({ source: 'ask', unsupportedFromCard: ['brand_new_unsupported'] });
  });

  it('reads a gated model\'s files with the person\'s saved token, and says it is gated to someone without one', async () => {
    expect(await parsers.pick('meta-llama/Llama-3.2-3B-Instruct', { ownerId: 'ann' })).toMatchObject({ parser: 'llama3_json', source: 'template' });
    expect(hf.asked.filter((ask) => ask.path.startsWith('/meta-llama/')).every((ask) => ask.token === 'hf_llama')).toBe(true);
    expect(await parsers.pick('meta-llama/Llama-3.2-3B-Instruct', { ownerId: 'bob' })).toMatchObject({
      source: 'ask',
      problem: 'Hugging Face would not show meta-llama/Llama-3.2-3B-Instruct\'s model files (401): the model is gated or does not exist. Check its name, or give a Hugging Face token that may read it',
    });
  });

  it('picks Mistral by name for a model that ships no template, and refuses a template with no tool calls in it', async () => {
    expect(await parsers.pick('mistralai/Mistral-Small-3.2-24B-Instruct-2506', { ownerId: 'bob' })).toMatchObject({ parser: 'mistral', source: 'name' });
    expect(await parsers.decide({ vllmModel: 'mistralai/Mixtral-8x7B-Instruct-v0.1' }, { newApp: true, ownerId: 'bob' })).toEqual({
      problem: 'mistralai/Mixtral-8x7B-Instruct-v0.1\'s chat template has no tool call format Koala knows: pick a parser, or turn tool calling off',
    });
  });

  it('fails with why when Hugging Face does not answer', async () => {
    await expect(parsers.decide({ vllmModel: 'someone/busy' }, { newApp: true, ownerId: 'bob' })).rejects.toBeInstanceOf(ChatTemplateUnread);
  });

  it('takes a parser registered for a custom image and refuses one the image lacks', async () => {
    await db.models.saveImageToolParsers({ image: 'vllm/vllm-openai:custom', appType: 'vllm', parsers: ['my-own'], source: 'probed', discoveredAt: '2026-12-16T00:00:00.000Z' });
    expect(await parsers.decide({ vllmModel: 'someone/busy', webTag: 'custom', vllmToolCallingEnabled: true, vllmToolCallParser: 'my-own' }, { newApp: true, ownerId: 'bob' })).toEqual({ vllmToolCallingEnabled: true, vllmToolCallParser: 'my-own' });
    expect(await parsers.decide({ vllmModel: 'someone/busy', vllmToolCallingEnabled: true, vllmToolCallParser: 'nobodys' }, { newApp: true, ownerId: 'bob' })).toEqual({ problem: `nobodys is not supported by ${VLLM_IMAGE}` });
  });
});
