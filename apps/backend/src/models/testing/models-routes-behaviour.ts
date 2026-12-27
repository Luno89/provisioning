import { beforeEach, describe, expect, it, vi, type Mock } from 'vitest';
import { matches, mock, type MockProxy } from 'vitest-mock-extended';
import type { MachineChoice } from '@koala/agent-engine/procedure';
import type { Database } from '../../platform/lib/db-interface.js';
import type { UserMetadata } from '../../platform/lib/types.js';
import { http, HttpResponse, interceptHttp } from '@koala/engine-core/testing/http';
import { PERSON, routesInProcess } from '../../platform/testing/routes.js';
import type { CredentialService } from '../../infrastructure/index.js';
import type { MachineService } from '../../machines/index.js';
import type { LocalSearchAnswer } from '../lib/local-run.js';
import { modelsRouter, type ModelsRouterDeps } from '../routes/models.js';
import { DependencyStates } from '../../platform/services/DependencyStates.js';
import { reportHuggingFaceTo } from '../../infrastructure/lib/huggingface.js';
import { MINICPM5_2B, QWEN3_8_27B_IQR_V4, QWEN_IMAGE_2_1, radianceModelsServing } from '../../infrastructure/testing/rad-files.js';

const hf = interceptHttp();

type Machines = Pick<MachineService, 'choiceProblem' | 'listDownloadedModels'>;

let db: Database;
let listed: Array<{ id: string; name: string; chatProblem?: string }>;
let credentials: MockProxy<Pick<CredentialService, 'resolveCredentials'>>;
let machines: MockProxy<Machines>;
let rateLimits: Mock<ModelsRouterDeps['rateLimits']>;

const deps = (extra: Partial<ModelsRouterDeps> = {}): ModelsRouterDeps => ({
  modelService: { list: async () => listed, listAsServed: async () => listed as never },
  db,
  credentialService: credentials,
  rateLimits,
  machines,
  ...extra,
});

const call = async (path: string, method: 'GET' | 'PUT' = 'GET', body?: unknown, extra: Partial<ModelsRouterDeps> = {}) => {
  const routes = await routesInProcess({ prefix: '/api/models', router: () => modelsRouter(deps(extra)), user: PERSON, db });
  return routes.request(method, `/api/models${path}`, { body });
};

const saveAccount = (fields: Partial<UserMetadata> = {}) => db.accounts.saveUser({ id: PERSON.id, email: PERSON.email, ...fields } as UserMetadata);
const account = async () => db.accounts.getUserById(PERSON.id);

export function modelsRoutesBehaviour(make: () => Promise<Database>): void {
  beforeEach(async () => {
    db = await make();
    listed = [{ id: 'tabby-qwen', name: 'Qwen on TabbyAPI' }];
    credentials = mock<Pick<CredentialService, 'resolveCredentials'>>();
    credentials.resolveCredentials.mockResolvedValue({ mode: 'none', env: {} });
    machines = mock<Machines>();
    rateLimits = vi.fn<ModelsRouterDeps['rateLimits']>(() => []);
    hf.resetHandlers();
    reportHuggingFaceTo(new DependencyStates({ process: 'backend', described: ['huggingface'], log: () => undefined }));
  });

  describe('model traffic', () => {
    it('shows the person the traffic of their own models', async () => {
      const bucket = { key: 'tabby', label: 'Tabby', inFlight: 1, queued: 0, totalRequests: 5, total429: 0, totalErrors: 0 };
      rateLimits.mockReturnValue([bucket]);
      expect(await call('/rate-limits')).toMatchObject({ status: 200, data: { buckets: [bucket] } });
      expect(rateLimits).toHaveBeenCalledWith(PERSON.id);
    });
  });

  describe('the models a person has', () => {
    it('lists them', async () => {
      expect(await call('/')).toMatchObject({ status: 200, data: [{ id: 'tabby-qwen' }] });
    });

    it('says why they cannot be listed', async () => {
      const gone = async (): Promise<never> => { throw new Error('store is gone'); };
      const answer = await call('/', 'GET', undefined, { modelService: { list: gone, listAsServed: gone } });
      expect(answer).toMatchObject({ status: 500, data: { error: 'store is gone' } });
    });
  });

  describe('the account default', () => {
    it('takes a model the person has, and shows it with the override', async () => {
      await saveAccount();
      expect(await call('/default', 'PUT', { modelId: 'tabby-qwen' })).toMatchObject({ status: 200, data: { success: true, defaultModelId: 'tabby-qwen' } });
      expect(await call('/default')).toMatchObject({ data: { defaultModelId: 'tabby-qwen', globalModelOverride: false } });
    });

    it('is cleared by null', async () => {
      await saveAccount({ defaultModelId: 'tabby-qwen' });
      expect(await call('/default', 'PUT', { modelId: null })).toMatchObject({ status: 200, data: { success: true, defaultModelId: null } });
      expect((await account())?.defaultModelId).toBeUndefined();
      expect(await call('/default')).toMatchObject({ data: { defaultModelId: null } });
    });

    it('refuses a model the person does not have, and one that is not a string', async () => {
      await saveAccount();
      expect(await call('/default', 'PUT', { modelId: 'nothing' })).toMatchObject({ status: 404, data: { error: 'Model not found' } });
      expect(await call('/default', 'PUT', { modelId: 7 })).toMatchObject({ status: 400, data: { error: 'modelId must be a string, or null to clear' } });
      expect((await account())?.defaultModelId).toBeUndefined();
    });

    it('refuses a model that cannot run Koala\'s chats, saying why, and keeps the default it had', async () => {
      await saveAccount({ defaultModelId: 'tabby-qwen' });
      listed = [{ id: 'tabby-qwen', name: 'Qwen on TabbyAPI' }, { id: 'vllm-1', name: 'Qwen', chatProblem: 'It is served without tool calling, which every Koala chat uses: turn tool calling on in its settings.' }];
      expect(await call('/default', 'PUT', { modelId: 'vllm-1' })).toMatchObject({ status: 400, data: { error: 'Qwen cannot run Koala\'s chats. It is served without tool calling, which every Koala chat uses: turn tool calling on in its settings.' } });
      expect((await account())?.defaultModelId).toBe('tabby-qwen');
    });

    it('answers 404 for a person with no account record', async () => {
      expect(await call('/default', 'PUT', { modelId: 'tabby-qwen' })).toMatchObject({ status: 404, data: { error: 'User not found' } });
    });

    it('takes an agent on one of the person\'s machines, and refuses one that cannot answer', async () => {
      await saveAccount();
      machines.choiceProblem.calledWith(PERSON.id, matches<MachineChoice>((choice) => choice.deviceId === 'gone')).mockResolvedValue('that machine is not one of yours any more');
      machines.choiceProblem.calledWith(PERSON.id, matches<MachineChoice>((choice) => choice.deviceId === 'd1')).mockResolvedValue(undefined);

      expect(await call('/default', 'PUT', { modelId: 'machine:d1:claude-code' })).toMatchObject({ status: 200, data: { defaultModelId: 'machine:d1:claude-code' } });
      expect(await call('/default', 'PUT', { modelId: 'machine:gone:claude-code' })).toMatchObject({ status: 400, data: { error: 'that machine is not one of yours any more' } });
      expect((await account())?.defaultModelId).toBe('machine:d1:claude-code');
    });

    it('refuses a machine where the server cannot reach people\'s machines', async () => {
      await saveAccount();
      expect(await call('/default', 'PUT', { modelId: 'machine:d1:claude-code' }, { machines: undefined })).toMatchObject({ status: 400, data: { error: 'this server cannot reach people\'s machines' } });
    });

    it('turns the override on and off', async () => {
      await saveAccount();
      expect(await call('/default/override', 'PUT', { override: true })).toMatchObject({ status: 200, data: { success: true, globalModelOverride: true } });
      expect(await call('/default')).toMatchObject({ data: { globalModelOverride: true } });
      expect(await call('/default/override', 'PUT', { override: false })).toMatchObject({ data: { globalModelOverride: false } });
      expect((await account())?.globalModelOverride).toBe(false);
    });

    it('refuses an override that is not true or false, and one for a person with no account', async () => {
      expect(await call('/default/override', 'PUT', { override: 'yes' })).toMatchObject({ status: 400, data: { error: 'override must be true or false' } });
      expect(await call('/default/override', 'PUT', { override: true })).toMatchObject({ status: 404, data: { error: 'User not found' } });
    });

    it('shows no default for a person with no account record', async () => {
      expect(await call('/default')).toMatchObject({ status: 200, data: { defaultModelId: null, globalModelOverride: false } });
    });
  });

  describe('the model that reads documents', () => {
    it('takes a model the person has, shows it and clears it', async () => {
      await saveAccount();
      expect(await call('/extractor', 'PUT', { modelId: 'tabby-qwen' })).toMatchObject({ status: 200, data: { success: true, extractionModelId: 'tabby-qwen' } });
      expect(await call('/extractor')).toMatchObject({ data: { extractionModelId: 'tabby-qwen' } });
      expect(await call('/extractor', 'PUT', { modelId: null })).toMatchObject({ data: { extractionModelId: null } });
      expect((await account())?.extractionModelId).toBeUndefined();
    });

    it('refuses a model the person does not have, one that is not a string, and a person with no account', async () => {
      expect(await call('/extractor', 'PUT', { modelId: 'nothing' })).toMatchObject({ status: 404, data: { error: 'Model not found' } });
      expect(await call('/extractor', 'PUT', { modelId: 4 })).toMatchObject({ status: 400 });
      expect(await call('/extractor', 'PUT', { modelId: 'tabby-qwen' })).toMatchObject({ status: 404, data: { error: 'User not found' } });
      expect(await call('/extractor')).toMatchObject({ data: { extractionModelId: null } });
    });

    it('says why it could not be set', async () => {
      const gone = async (): Promise<never> => { throw new Error('store is gone'); };
      const answer = await call('/extractor', 'PUT', { modelId: 'x' }, { modelService: { list: gone, listAsServed: gone } });
      expect(answer).toMatchObject({ status: 500, data: { error: 'store is gone' } });
    });
  });

  describe('looking up models on Hugging Face', () => {
    const tree = [{ type: 'file', path: 'a.safetensors', size: 100 }, { type: 'file', path: 'b.safetensors', size: 300 }, { type: 'directory', path: 'sub' }];

    it('sizes a model by its files, with the person\'s token', async () => {
      credentials.resolveCredentials.mockResolvedValue({ mode: 'user', env: { HF_TOKEN: 'hf_token' } } as never);
      let authorization: string | null = null;
      hf.use(http.get('https://huggingface.co/api/models/org/model/tree/main', ({ request }) => {
        authorization = request.headers.get('authorization');
        return HttpResponse.json(tree);
      }));
      expect(await call('/hf-size?repo=org/model')).toMatchObject({ status: 200, data: { totalBytes: 400, fileCount: 2 } });
      expect(authorization).toBe('Bearer hf_token');
      expect(credentials.resolveCredentials).toHaveBeenCalledWith(PERSON.id, 'huggingface');
    });

    it('gives the download\'s size alone: what fits on the GPUs is the deploy plan\'s to say', async () => {
      hf.use(http.get('https://huggingface.co/api/models/org/model/tree/dev', () => HttpResponse.json(tree)));
      const answer = await call('/hf-size?repo=org/model&revision=dev&maxSeqLen=1000&gpuCount=2&cacheMode=Q8');
      expect(answer.data).toEqual({ totalBytes: 400, fileCount: 2 });
    });

    it('needs a repo, and says when the model or revision is not there', async () => {
      expect(await call('/hf-size')).toMatchObject({ status: 400, data: { error: 'repo is required' } });
      hf.use(http.get('https://huggingface.co/api/models/org/gone/tree/:rev', () => new HttpResponse(null, { status: 404 })));
      expect(await call('/hf-size?repo=org/gone')).toMatchObject({ status: 500, data: { error: 'Model or revision not found: org/gone@main' } });
      expect(await call('/hf-size?repo=org/gone&revision=v2')).toMatchObject({ data: { error: 'Model or revision not found: org/gone@v2' } });
    });

    it('answers that Hugging Face is not answering, since when and why, when it fails for now', async () => {
      hf.use(http.get('https://huggingface.co/api/models/org/model/tree/main', () => new HttpResponse(null, { status: 500 })));
      const answer = await call('/hf-size?repo=org/model');
      expect(answer.status).toBe(503);
      expect((answer.data as { error: string }).error).toMatch(/^Hugging Face isn't answering since \d\d:\d\d UTC: it answered 500$/);
    });

    it('searches text models and models that read images for vLLM, any for the rest, and the EXL3 collection for TabbyAPI', async () => {
      const seen: string[] = [];
      hf.use(
        http.get('https://huggingface.co/api/models', ({ request }) => {
          seen.push(new URL(request.url).search);
          return HttpResponse.json([{ id: 'org/a', downloads: 5, likes: 1, tags: ['t'] }]);
        }),
        http.get('https://huggingface.co/api/collections/turboderp/exl3-models', () => HttpResponse.json({ items: [
          { repoType: 'model', id: 'turboderp/small', downloads: 1 },
          { repoType: 'model', id: 'turboderp/big', downloads: 9 },
          { repoType: 'dataset', id: 'turboderp/data', downloads: 99 },
        ] })),
      );
      expect((await call('/search?q=qwen&appType=vllm')).data).toEqual([{ id: 'org/a', downloads: 5, likes: 1, tags: ['t'] }]);
      await call('/search?q=qwen');
      expect([...seen].sort()).toEqual(['?search=qwen&sort=downloads&direction=-1&limit=20', '?search=qwen&sort=downloads&direction=-1&limit=20&filter=image-text-to-text', '?search=qwen&sort=downloads&direction=-1&limit=20&filter=text-generation']);
      hf.use(http.get('https://huggingface.co/api/models/RedHatAI/Qwen3.8-27B-MXFP4', () => HttpResponse.json({ id: 'RedHatAI/Qwen3.8-27B-MXFP4', downloads: 3, likes: 0, tags: ['image-text-to-text'] })));
      expect((await call('/search?q=RedHatAI/Qwen3.8-27B-MXFP4&appType=vllm')).data).toEqual([{ id: 'RedHatAI/Qwen3.8-27B-MXFP4', downloads: 3, likes: 0, tags: ['image-text-to-text'] }, { id: 'org/a', downloads: 5, likes: 1, tags: ['t'] }]);
      hf.use(http.get('https://huggingface.co/api/models/nobody/nothing', () => HttpResponse.json({ error: 'Repository not found' }, { status: 404 })));
      expect((await call('/search?q=nobody/nothing&appType=vllm')).data).toEqual([{ id: 'org/a', downloads: 5, likes: 1, tags: ['t'] }]);
      expect((await call('/search?appType=tabbyapi')).data).toEqual([
        { id: 'turboderp/big', downloads: 9, likes: 0, tags: [] },
        { id: 'turboderp/small', downloads: 1, likes: 0, tags: [] },
      ]);
    });

    it('searches one local run: the formats an NVIDIA machine can run, each named with its engine', async () => {
      hf.use(
        http.get('https://huggingface.co/api/models', () => HttpResponse.json([{ id: 'org/a', downloads: 5, likes: 1, tags: [] }])),
        http.get('https://huggingface.co/api/collections/turboderp/exl3-models', () => HttpResponse.json({ items: [
          { repoType: 'model', id: 'turboderp/small', downloads: 1 },
          { repoType: 'model', id: 'org/a', downloads: 9 },
        ] })),
      );
      machines.listDownloadedModels.mockResolvedValue({ ok: true, value: { totalBytes: 0, models: [] } });
      expect((await call('/local-search?vendor=nvidia&machineId=desk')).data).toEqual({
        candidates: [
          { repo: 'org/a', engine: 'tabbyapi', format: 'exl3', downloads: 9 },
          { repo: 'turboderp/small', engine: 'tabbyapi', format: 'exl3', downloads: 1 },
        ],
        unnamed: [],
        unsearched: [],
      });
      expect(await call('/local-search?vendor=intel&machineId=desk')).toMatchObject({ status: 400, data: { error: 'vendor must be nvidia or amd' } });
      expect(await call('/local-search?vendor=nvidia')).toMatchObject({ status: 400, data: { error: 'machineId is required' } });
    });

    it('says why what the machine keeps could not be read, never that it keeps nothing, and still searches the catalogue', async () => {
      hf.use(
        http.get('https://huggingface.co/api/models', () => HttpResponse.json([{ id: 'org/a', downloads: 5, likes: 1, tags: [] }])),
        http.get('https://huggingface.co/api/collections/turboderp/exl3-models', () => HttpResponse.json({ items: [] })),
      );
      const candidates = [{ repo: 'org/a', engine: 'vllm', format: 'safetensors', downloads: 5, likes: 1 }];
      machines.listDownloadedModels.mockResolvedValue({ ok: false, status: 409, error: 'Desk is not connected, so its downloaded models cannot be read' });
      expect(await call('/local-search?vendor=nvidia&machineId=desk')).toMatchObject({ status: 200, data: { candidates, machineUnread: 'Desk is not connected, so its downloaded models cannot be read' } });
      expect(await call('/local-search?vendor=nvidia&machineId=desk', 'GET', undefined, { machines: undefined })).toMatchObject({ status: 200, data: { candidates, machineUnread: 'this server cannot reach people\'s machines' } });
    });

    it('says which engine\'s models could not be searched when only one search failed, and lists the other\'s', async () => {
      machines.listDownloadedModels.mockResolvedValue({ ok: true, value: { totalBytes: 0, models: [] } });
      hf.use(
        http.get('https://huggingface.co/api/models', () => HttpResponse.json([{ id: 'org/a', downloads: 5, likes: 1, tags: [] }])),
        http.get('https://huggingface.co/api/collections/turboderp/exl3-models', () => new HttpResponse(null, { status: 404 })),
      );
      const { data } = await call('/local-search?vendor=nvidia&machineId=desk') as { data: LocalSearchAnswer };
      expect(data.candidates.map((found) => found.repo)).toEqual(['org/a']);
      expect(data.unsearched.map((search) => search.engine)).toEqual(['tabbyapi']);
      expect(data.unsearched[0]?.problem).not.toBe('');
    });

    it('lists what the machine keeps when Hugging Face is not answering, each under its own repository, and says the catalogue is not', async () => {
      machines.listDownloadedModels.mockResolvedValue({ ok: true, value: { totalBytes: 41, models: [
        { cache: 'vllm-model-cache', folder: 'qwen-qwen3-8b', sizeBytes: 16, complete: true, source: { repo: 'Qwen/Qwen3-8B' }, usedBy: [] },
        { cache: 'vllm-model-cache', folder: 'llama-llama3-8b', sizeBytes: 17, complete: false, usedBy: [] },
        { cache: 'vllm-model-cache', folder: 'from-before', sizeBytes: 3, complete: true, usedBy: [] },
        { cache: 'tabbyapi-model-cache', folder: 'turboderp-qwen-exl3-6-0bpw', sizeBytes: 8, complete: true, source: { repo: 'turboderp/qwen-exl3', revision: '6.0bpw' }, usedBy: [] },
      ] } });
      hf.use(
        http.get('https://huggingface.co/api/models', () => new HttpResponse(null, { status: 429, headers: { 'retry-after': '30' } })),
        http.get('https://huggingface.co/api/collections/turboderp/exl3-models', () => new HttpResponse(null, { status: 503 })),
      );
      const answer = await call('/local-search?vendor=nvidia&machineId=desk');
      expect(answer.status).toBe(200);
      const found = answer.data as LocalSearchAnswer;
      expect(found.unsearched.map((search) => search.engine)).toEqual(['tabbyapi', 'vllm']);
      for (const { problem } of found.unsearched) expect(problem).toMatch(/^Hugging Face isn't answering since \d\d:\d\d UTC: /);
      expect(found.candidates).toEqual([
        { repo: 'Qwen/Qwen3-8B', engine: 'vllm', format: 'safetensors', sizeBytes: 16, onMachine: true },
        { repo: 'turboderp/qwen-exl3', revision: '6.0bpw', engine: 'tabbyapi', format: 'exl3', sizeBytes: 8, onMachine: true },
      ]);
      expect(found.unnamed).toEqual([{ folder: 'from-before', engine: 'vllm', sizeBytes: 3 }]);
      expect(found).not.toHaveProperty('machineUnread');
      expect(machines.listDownloadedModels).toHaveBeenCalledWith(expect.anything(), 'desk');
    });

    it('answers a search that Hugging Face failed for now with its state, since when and why', async () => {
      hf.use(
        http.get('https://huggingface.co/api/models', () => new HttpResponse(null, { status: 429, headers: { 'retry-after': '30' } })),
        http.get('https://huggingface.co/api/collections/turboderp/exl3-models', () => new HttpResponse(null, { status: 503 })),
      );
      for (const path of ['/search?q=x', '/search?appType=tabbyapi']) {
        const answer = await call(path);
        expect(answer.status).toBe(503);
        expect((answer.data as { error: string }).error).toMatch(/^Hugging Face isn't answering since \d\d:\d\d UTC: /);
      }
    });

    it('offers Radiance StillDeadcode\'s .rad models alone, whatever each does, last updated first, with what each does and when it was updated and no download count', async () => {
      const seen: string[] = [];
      hf.use(...radianceModelsServing([MINICPM5_2B, QWEN_IMAGE_2_1], seen));
      expect((await call('/search?q=&appType=radiance')).data).toEqual([
        { id: QWEN_IMAGE_2_1.repo, likes: 1, tags: ['text-to-image'], pipeline: 'text-to-image', lastModified: QWEN_IMAGE_2_1.lastModified },
        { id: MINICPM5_2B.repo, likes: 1, tags: ['text-generation'], pipeline: 'text-generation', lastModified: MINICPM5_2B.lastModified },
      ]);
      expect(seen).toEqual(['?author=StillDeadcode&full=true&sort=lastModified&direction=-1&limit=1000']);
    });

    it('lists the .rad files of a Radiance model with their sizes, with the person\'s token', async () => {
      credentials.resolveCredentials.mockResolvedValue({ mode: 'user', env: { HF_TOKEN: 'hf_token' } } as never);
      let authorization: string | null = null;
      hf.use(
        http.get(`https://huggingface.co/api/models/${QWEN3_8_27B_IQR_V4.repo}/tree/main`, ({ request }) => {
          authorization = request.headers.get('authorization');
          return HttpResponse.json(QWEN3_8_27B_IQR_V4.files.map((file) => ({ type: 'file', ...file })));
        }),
      );
      expect((await call(`/rad-files?repo=${QWEN3_8_27B_IQR_V4.repo}`)).data).toEqual([
        { file: 'qwen3.8-27b-iq2r-v4.rad', bytes: 11811160064 },
        { file: 'qwen3.8-27b-iq4r-v4.rad', bytes: 17179869184 },
      ]);
      expect(authorization).toBe('Bearer hf_token');
    });

    it('needs a repo for its .rad files, and says when it has none', async () => {
      expect(await call('/rad-files')).toMatchObject({ status: 400, data: { error: 'repo is required' } });
      hf.use(http.get('https://huggingface.co/api/models/org/model/tree/main', () => HttpResponse.json([{ type: 'file', path: 'model.safetensors', size: 9 }])));
      expect(await call('/rad-files?repo=org/model')).toMatchObject({ status: 500, data: { error: 'org/model has no .rad file for Radiance to serve' } });
    });

    it('lists a model\'s branches, highest bits per weight first', async () => {
      hf.use(http.get('https://huggingface.co/api/models/org/model/refs', () => HttpResponse.json({ branches: [{ name: 'main' }, { name: '4.0bpw' }, { name: '6.0bpw' }] })));
      expect((await call('/hf-branches?repo=org/model')).data).toEqual(['6.0bpw', '4.0bpw', 'main']);
    });

    it('needs a repo for branches, and says when the model is not there', async () => {
      expect(await call('/hf-branches')).toMatchObject({ status: 400, data: { error: 'repo is required' } });
      hf.use(http.get('https://huggingface.co/api/models/org/gone/refs', () => new HttpResponse(null, { status: 404 })));
      expect(await call('/hf-branches?repo=org/gone')).toMatchObject({ status: 500, data: { error: 'Model not found: org/gone' } });
    });
  });
}
