import { beforeEach, describe, expect, it } from 'vitest';
import { mock, type MockProxy } from 'vitest-mock-extended';
import { PERSON, routesInProcess } from '../../platform/testing/routes.js';
import { ChatTemplateUnread } from '../services/ChatTemplates.js';
import type { ToolCallParsers } from '../services/ToolCallParsers.js';
import { toolCallParsersRouter } from './tool-call-parsers.js';

let parsers: MockProxy<Pick<ToolCallParsers, 'list' | 'pick'>>;

const routes = (user = PERSON) => routesInProcess({ prefix: '/api/tool-call-parsers', router: () => toolCallParsersRouter({ parsers }), user });

beforeEach(() => {
  parsers = mock<Pick<ToolCallParsers, 'list' | 'pick'>>();
  parsers.list.mockResolvedValue([
    { parser: 'hermes', label: 'Hermes, Qwen 2.5, QwQ, Qwen 3', template: [{ contains: '<tool_call>' }], names: [], shipped: true },
    { parser: 'mistral', label: 'Mistral', template: [], names: [], shipped: true },
  ]);
});

describe('the tool call parsers the browser lists', () => {
  it('scopes choices to the requested server appType, vendor, and image', async () => {
    const answer = await (await routes()).get('/api/tool-call-parsers?appType=vllm&vendor=amd');
    expect(answer.status).toBe(200);
    expect(answer.data).toEqual([{ parser: 'hermes', label: 'Hermes, Qwen 2.5, QwQ, Qwen 3' }, { parser: 'mistral', label: 'Mistral' }]);
    expect(parsers.list).toHaveBeenCalledWith({ appType: 'vllm', vendor: 'amd' });
  });

  it('rejects an unknown appType or vendor query parameter', async () => {
    const r = await routes();
    expect(await r.get('/api/tool-call-parsers?appType=wordpress')).toMatchObject({ status: 400 });
    expect(await r.get('/api/tool-call-parsers?vendor=intel')).toMatchObject({ status: 400 });
  });
});

describe('the parser chosen for the model a person picked, and Look again refresh', () => {
  const resolved = {
    parser: 'hermes',
    source: 'card' as const,
    sourceLabel: 'from the model\'s card',
    image: 'vllm/vllm-openai:v0.32.0',
    hfRevision: 'abc123',
    checkedAt: '2026-12-16T15:00:00.000Z',
    cached: false,
    availableParsers: [{ parser: 'hermes', label: 'Hermes, Qwen 2.5, QwQ, Qwen 3' }],
  };

  it('picks as the signed-in person, passing scope, revision, token and refresh flag', async () => {
    parsers.pick.mockResolvedValue(resolved);
    const answer = await (await routes()).post('/api/tool-call-parsers/pick', {
      model: 'Qwen/Qwen3-8B',
      hfToken: 'hf_typed',
      appType: 'vllm',
      vendor: 'amd',
      revision: 'main',
      refresh: true,
    });
    expect(answer).toMatchObject({ status: 200, data: resolved });
    expect(parsers.pick).toHaveBeenCalledWith('Qwen/Qwen3-8B', {
      ownerId: PERSON.id,
      token: 'hf_typed',
      appType: 'vllm',
      vendor: 'amd',
      revision: 'main',
      refresh: true,
    });
  });

  it('supports POST /refresh as an explicit Look again endpoint', async () => {
    parsers.pick.mockResolvedValue(resolved);
    const answer = await (await routes()).post('/api/tool-call-parsers/refresh', { model: 'Qwen/Qwen3-8B' });
    expect(answer).toMatchObject({ status: 200, data: resolved });
    expect(parsers.pick).toHaveBeenCalledWith('Qwen/Qwen3-8B', { ownerId: PERSON.id, refresh: true });
  });

  it('answers an undecided ask outcome as 200 with problem and availableParsers', async () => {
    const asked = { source: 'ask' as const, problem: 'pick a parser', image: 'vllm/vllm-openai:v0.32.0', availableParsers: [{ parser: 'hermes', label: 'Hermes' }] };
    parsers.pick.mockResolvedValue(asked);
    expect(await (await routes()).post('/api/tool-call-parsers/pick', { model: 'someone/model' })).toMatchObject({ status: 200, data: asked });
  });

  it('refuses invalid body fields before calling the service', async () => {
    const r = await routes();
    expect(await r.post('/api/tool-call-parsers/pick', {})).toMatchObject({ status: 400, data: { error: 'model must be the model\'s name on Hugging Face' } });
    expect(await r.post('/api/tool-call-parsers/pick', { model: 'a/b', hfToken: 7 })).toMatchObject({ status: 400, data: { error: 'hfToken must be text' } });
    expect(await r.post('/api/tool-call-parsers/pick', { model: 'a/b', refresh: 'yes' })).toMatchObject({ status: 400, data: { error: 'refresh must be true or false' } });
    expect(parsers.pick).not.toHaveBeenCalled();
  });

  it('answers 502 with why when Hugging Face did not answer', async () => {
    parsers.pick.mockRejectedValue(new ChatTemplateUnread('Hugging Face did not answer for a/b: it answered 503'));
    expect(await (await routes()).post('/api/tool-call-parsers/pick', { model: 'a/b' })).toMatchObject({ status: 502, data: { error: 'Hugging Face did not answer for a/b: it answered 503' } });
  });
});
