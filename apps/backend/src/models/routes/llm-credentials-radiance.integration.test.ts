import { afterAll, describe, expect, it } from 'vitest';
import { callModel } from '@koala/agent-engine';
import { llmCredentialsRouter } from './llm-credentials.js';
import { ModelService } from '../services/ModelService.js';
import { mountRouter, TEST_USER, type Harness } from '../../platform/routes/test-harness.js';
import { startModelStandIn } from '../testing/model-stand-in.js';
import { decryptValue } from '../../platform/lib/crypto.js';

const DATA_KEY = 'test-data-key-0123456789abcdef0123456789abcdef';
const RADIANCE_KEY = 'radiance-test-key';

const radiance = await startModelStandIn('from radiance ', { apiKey: RADIANCE_KEY, model: 'qwen3-30b', listed: ['qwen3-30b', 'gemma-3-12b'] });
const empty = await startModelStandIn('unused', { apiKey: RADIANCE_KEY, listed: [] });
const gone = await startModelStandIn('unused');
const goneAddress = new URL(gone.baseUrl);
await gone.close();

const harness: Harness = await mountRouter({
  prefix: '/api/credentials',
  router: (db) => llmCredentialsRouter({ db, dataKey: DATA_KEY, endpointRules: { lab: true }, modelsChanged: () => undefined }),
});

afterAll(async () => {
  await Promise.all([harness.close(), radiance.close(), empty.close()]);
});

const portOf = (baseUrl: string) => new URL(baseUrl).port;

const connect = async (body: Record<string, unknown>) => {
  const answer = await fetch(harness.url('/api/credentials/llm'), { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ provider: 'radiance', ...body }) });
  return { status: answer.status, body: await answer.json() as { error?: string; endpoints?: unknown[] } };
};

const models = () => new ModelService(harness.db, { getAll: async () => [] } as never, {} as never, {} as never, { read: async () => undefined }, DATA_KEY, { lab: true });

describe('connecting a Radiance server', () => {
  it('reads the models of a Radiance on one of the person\'s machines, offers them with every other model, and chats through them with its key', async () => {
    await harness.db.machines.saveLocalAgentDevice({ id: 'gpu-box', ownerId: TEST_USER.id, name: 'gpu-box', rootDir: '/home/me', createdAt: new Date().toISOString(), meshIp: '127.0.0.1' });

    const connected = await connect({ machineId: 'gpu-box', port: portOf(radiance.baseUrl), apiKey: RADIANCE_KEY });

    expect(connected.status).toBe(200);
    const listed = (await models().list(TEST_USER.id)).filter((model) => model.sourceLabel === 'Radiance');
    expect(listed.map((model) => model.name).sort()).toEqual(['Radiance · gemma-3-12b', 'Radiance · qwen3-30b']);
    const rows = (await harness.db.models.getModelEndpoints()).filter((row) => row.ownerId === TEST_USER.id);
    expect(rows.every((row) => row.apiKeyEnc !== undefined && decryptValue(row.apiKeyEnc, DATA_KEY) === RADIANCE_KEY)).toBe(true);

    const qwen = listed.find((model) => model.model === 'qwen3-30b')!;
    const { baseUrl, apiKey } = await models().resolveBaseUrl(TEST_USER.id, qwen.id);
    const answered = await callModel({ endpoint: { baseUrl, apiKey, model: qwen.model, rateLimitKey: qwen.id, ownerId: TEST_USER.id, label: qwen.name }, messages: [{ role: 'user', content: 'hello' }], maxTokens: 8 });
    expect(answered.content).toBe('from radiance ');
  });

  it('takes a typed address of the server', async () => {
    const connected = await connect({ baseUrl: `http://127.0.0.1:${portOf(radiance.baseUrl)}`, apiKey: RADIANCE_KEY });
    expect(connected.status).toBe(200);
    expect((await harness.db.models.getModelEndpoints()).filter((row) => row.provider === 'radiance').map((row) => row.baseUrl)).toContain(radiance.baseUrl);
  });

  it('re-reads its models on refresh with the address and key it was connected with, adding the ones it has loaded since', async () => {
    const loading = await startModelStandIn('loaded ', { apiKey: RADIANCE_KEY, model: 'first', listed: ['first'] });
    expect((await connect({ baseUrl: loading.baseUrl, apiKey: RADIANCE_KEY })).status).toBe(200);
    const kept = (await harness.db.models.getModelEndpoints()).find((row) => row.baseUrl === loading.baseUrl)!;

    loading.list(['first', 'second']);
    const refreshed = await fetch(harness.url('/api/credentials/llm/radiance/refresh'), { method: 'POST' });

    expect(refreshed.status).toBe(200);
    expect(await refreshed.json()).toMatchObject({ added: 1, unmatched: 0 });
    const rows = (await harness.db.models.getModelEndpoints()).filter((row) => row.baseUrl === loading.baseUrl);
    expect(rows.map((row) => row.name).sort()).toEqual(['Radiance · first', 'Radiance · second']);
    expect(rows.find((row) => row.model === 'first')?.id).toBe(kept.id);
    expect(rows.every((row) => row.provider === 'radiance' && decryptValue(row.apiKeyEnc!, DATA_KEY) === RADIANCE_KEY)).toBe(true);
    expect((await models().list(TEST_USER.id)).map((model) => model.name)).toContain('Radiance · second');

    await loading.close();
    const down = await fetch(harness.url('/api/credentials/llm/radiance/refresh'), { method: 'POST' });
    expect(down.status).toBe(400);
    expect((await down.json() as { error: string }).error).toMatch(new RegExp(`^Radiance at ${loading.baseUrl.replace(/\./g, '\\.')} could not be reached: .+\\. Check that it is running and listens on port ${portOf(loading.baseUrl)}\\.$`));
  });

  it('says what to do when the key is refused, nothing answers, or it serves no models', async () => {
    const refused = await connect({ baseUrl: radiance.baseUrl, apiKey: 'wrong' });
    expect(refused).toEqual({ status: 400, body: { error: `Radiance at ${radiance.baseUrl} refused the key. Give the RADIANCE_API_KEY it was started with.` } });

    const silent = await connect({ baseUrl: `http://127.0.0.1:${goneAddress.port}`, apiKey: RADIANCE_KEY });
    expect(silent.status).toBe(400);
    expect(silent.body.error).toMatch(new RegExp(`^Radiance at http://127\\.0\\.0\\.1:${goneAddress.port}/v1 could not be reached: .+\\. Check that it is running and listens on port ${goneAddress.port}\\.$`));

    const nothing = await connect({ baseUrl: empty.baseUrl, apiKey: RADIANCE_KEY });
    expect(nothing).toEqual({ status: 400, body: { error: `Radiance at ${empty.baseUrl} serves no models yet. Load a model into it, then connect it again.` } });
  });
});
