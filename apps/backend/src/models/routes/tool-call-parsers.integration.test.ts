import axios from 'axios';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { encryptValue } from '../../platform/lib/crypto.js';
import { mountRouter, TEST_USER, type Harness } from '../../platform/routes/test-harness.js';
import { startHuggingFaceStandIn, type HuggingFaceStandIn } from '../testing/hugging-face-stand-in.js';
import { chatTemplatesOverHttp } from '../services/ChatTemplates.js';
import { seedToolCallParsers } from '../services/tool-call-parser-seed.js';
import { ToolCallParsers } from '../services/ToolCallParsers.js';
import { toolCallParsersRouter } from './tool-call-parsers.js';
import { savedHuggingFaceTokenOf } from '../../infrastructure/index.js';

const KEY = 'test-key-that-is-at-least-32-characters-long';
const quiet = { validateStatus: () => true };

let hf: HuggingFaceStandIn;
let site: Harness;

beforeAll(async () => {
  hf = await startHuggingFaceStandIn({
    'Qwen/Qwen2.5-0.5B-Instruct': { fixture: 'Qwen/Qwen2.5-0.5B-Instruct', as: 'tokenizer_config.json', revision: 'rev-1' },
    'meta-llama/Llama-3.2-3B-Instruct': { fixture: 'meta-llama/Llama-3.2-3B-Instruct', needsToken: 'hf_saved', revision: 'rev-2' },
    'org/card-model': { card: 'vllm serve org/card-model --tool-call-parser qwen3_coder', revision: 'rev-c1' },
    'someone/busy': { answers: 500 },
  });
  site = await mountRouter({
    prefix: '/api/tool-call-parsers',
    db: 'own',
    router: async (db) => {
      await seedToolCallParsers(db.models);
      await db.accounts.saveUser({ id: TEST_USER.id, email: TEST_USER.email, twoFactorEnabled: false, emailVerified: true, createdAt: 'x', credentials: { huggingface: { hfToken: encryptValue('hf_saved', KEY) } } } as never);
      const parsers = new ToolCallParsers({
        store: db.models,
        templates: chatTemplatesOverHttp(hf.url),
        savedToken: savedHuggingFaceTokenOf(db.accounts, KEY),
      });
      return toolCallParsersRouter({ parsers });
    },
  });
});

afterAll(async () => {
  await site.close();
  await hf.close();
});

describe('the tool call parser routes, on pinned image parsers, Mongo cache and Hugging Face over HTTP', () => {
  it('list parsers scoped to each server image', async () => {
    const { data: vllm } = await axios.get<{ parser: string; label: string }[]>(site.url('/api/tool-call-parsers'));
    expect(vllm).toHaveLength(54);
    expect(vllm).toContainEqual({ parser: 'hermes', label: 'Hermes, Qwen 2.5, QwQ, Qwen 3' });

    const { data: tabby } = await axios.get<{ parser: string; label: string }[]>(site.url('/api/tool-call-parsers?appType=tabbyapi'));
    expect(tabby.map((entry) => entry.parser)).toContain('mistral');
    expect(tabby.map((entry) => entry.parser)).not.toContain('hermes');

    const { data: radiance } = await axios.get<{ parser: string; label: string }[]>(site.url('/api/tool-call-parsers?appType=radiance'));
    expect(radiance).toEqual([]);
  });

  it('pick from card or template, cache in Mongo, refresh via Look again, and isolate gated models by token', async () => {
    expect((await axios.post(site.url('/api/tool-call-parsers/pick'), { model: 'Qwen/Qwen2.5-0.5B-Instruct' })).data).toMatchObject({ parser: 'hermes', source: 'template', cached: false });
    expect((await axios.post(site.url('/api/tool-call-parsers/pick'), { model: 'Qwen/Qwen2.5-0.5B-Instruct' })).data).toMatchObject({ parser: 'hermes', source: 'template', cached: true });
    expect((await axios.post(site.url('/api/tool-call-parsers/pick'), { model: 'org/card-model' })).data).toMatchObject({ parser: 'qwen3_coder', source: 'card', sourceLabel: 'from the model\'s card', cached: false });
    hf.set('org/card-model', { card: 'vllm serve org/card-model --tool-call-parser hermes', revision: 'rev-c2' });
    expect((await axios.post(site.url('/api/tool-call-parsers/refresh'), { model: 'org/card-model' })).data).toMatchObject({ parser: 'hermes', source: 'card', hfRevision: 'rev-c2', cached: false });
    expect((await axios.post(site.url('/api/tool-call-parsers/pick'), { model: 'meta-llama/Llama-3.2-3B-Instruct' })).data).toMatchObject({ parser: 'llama3_json', source: 'template' });
    expect((await axios.post(site.url('/api/tool-call-parsers/pick'), { model: 'meta-llama/Llama-3.2-3B-Instruct', hfToken: 'hf_wrong' })).data).toMatchObject({
      source: 'ask',
      problem: 'Hugging Face would not show meta-llama/Llama-3.2-3B-Instruct\'s model files (401): the model is gated or does not exist. Check its name, or give a Hugging Face token that may read it',
    });
  });

  it('answer 502 with why when Hugging Face fails', async () => {
    const answer = await axios.post(site.url('/api/tool-call-parsers/pick'), { model: 'someone/busy' }, quiet);
    expect(answer.status).toBe(502);
    expect(answer.data).toMatchObject({ error: 'Hugging Face did not answer for someone/busy: it answered 500' });
    expect(Object.keys(answer.data as object).sort()).toEqual(['error', 'errorId']);
  });
});
