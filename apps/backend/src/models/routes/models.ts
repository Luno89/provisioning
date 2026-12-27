import { Router, type Request } from 'express';
import { machineChoice } from '@koala/agent-engine/procedure';
import { asyncRoute, at, DependencyDownError, principalFrom, type Database } from '../../platform/index.js';
import type { CredentialService } from '../../infrastructure/index.js';
import type { MachineService } from '../../machines/index.js';
import {
  getHfModelSize, searchHfModels,
  getExl3ModelCollection, getHfModelBranches, getRadFiles, searchRadianceModels, searchVllmModels,
} from '../../infrastructure/lib/huggingface.js';
import { cannotChat, type ModelProvider } from '../lib/model-registry.js';
import { localModelsSource, localSearchSources, mergeLocalCandidates, type LocalSearchAnswer, type LocalSource,type WeightsFormat } from '../lib/local-run.js';

const userOf = (req: Request): { id: string; email: string } =>
  (req as unknown as { user: { id: string; email: string } }).user;

export interface ModelsRouterDeps {
  modelService: { list(userId: string): Promise<Array<Pick<ModelProvider, 'id' | 'name' | 'chatProblem'>>>; listAsServed(userId: string): Promise<ModelProvider[]> };
  db: Pick<Database, 'accounts'>;
  credentialService: Pick<CredentialService, 'resolveCredentials'>;
  machines?: Pick<MachineService, 'choiceProblem' | 'listDownloadedModels'> | undefined;
  rateLimits: (ownerId: string) => unknown;
}

const NO_MACHINES_HERE = 'this server cannot reach people\'s machines';

const messageOf =(err: unknown): string => (err instanceof Error ? err.message : String(err));

const failedWith = (err: unknown): number => (err instanceof DependencyDownError ? err.status : 500);

const statusOf = (err: unknown): unknown => at(at(err, 'response'), 'status');

const queryText = (req: Request, key: string): string | undefined => {
  const value = req.query[key];
  return typeof value === 'string' ? value : undefined;
};

export function modelsRouter(deps: ModelsRouterDeps): Router {
  const { modelService, db, credentialService } = deps;
  const router = Router();

  router.get('/rate-limits', asyncRoute(async (req, res) => {
    res.json({ buckets: deps.rateLimits(userOf(req).id) });
  }));

  router.get('/', asyncRoute(async (req, res) => {
    try {
      res.json(await modelService.listAsServed(userOf(req).id));
    } catch (err) {
      res.status(500).json({ error: messageOf(err) });
    }
  }));

  router.put('/default', asyncRoute(async (req, res) => {
    const user = userOf(req);
    const modelId = at(req.body, 'modelId');
    if (modelId !== null && typeof modelId !== 'string') {
      return res.status(400).json({ error: 'modelId must be a string, or null to clear' });
    }
    const onMachine = machineChoice(modelId);
    if (onMachine) {
      if (!deps.machines) return res.status(400).json({ error: NO_MACHINES_HERE });
      const problem = await deps.machines.choiceProblem(user.id, onMachine);
      if (problem) return res.status(400).json({ error: problem });
    } else if (modelId) {
      const owned = (await modelService.list(user.id)).find((m) => m.id === modelId);
      if (!owned) return res.status(404).json({ error: 'Model not found' });
      const refused = cannotChat(owned);
      if (refused) return res.status(400).json({ error: refused });
    }
    const record = await db.accounts.getUserById(user.id);
    if (!record) return res.status(404).json({ error: 'User not found' });
    const { defaultModelId: _replaced, ...kept } = record;
    await db.accounts.saveUser(modelId ? { ...kept, defaultModelId: modelId } : kept);
    res.json({ success: true, defaultModelId: modelId || null });
  }));

  router.put('/default/override', asyncRoute(async (req, res) => {
    const override = at(req.body, 'override');
    if (typeof override !== 'boolean') {
      return res.status(400).json({ error: 'override must be true or false' });
    }
    const record = await db.accounts.getUserById(userOf(req).id);
    if (!record) return res.status(404).json({ error: 'User not found' });
    await db.accounts.saveUser({ ...record, globalModelOverride: override });
    res.json({ success: true, globalModelOverride: override });
  }));

  router.get('/default', asyncRoute(async (req, res) => {
    const record = await db.accounts.getUserById(userOf(req).id);
    res.json({
      defaultModelId: record?.defaultModelId ?? null,
      globalModelOverride: record?.globalModelOverride === true,
    });
  }));

  router.put('/extractor', asyncRoute(async (req, res) => {
    try {
      const user = userOf(req);
      const modelId = at(req.body, 'modelId');
      if (modelId !== null && typeof modelId !== 'string') {
        return res.status(400).json({ error: 'modelId must be a string, or null to clear' });
      }
      if (modelId) {
        const owned = (await modelService.list(user.id)).some((m) => m.id === modelId);
        if (!owned) return res.status(404).json({ error: 'Model not found' });
      }
      const record = await db.accounts.getUserById(user.id);
      if (!record) return res.status(404).json({ error: 'User not found' });
      const { extractionModelId: _replaced, ...kept } = record;
      await db.accounts.saveUser(modelId ? { ...kept, extractionModelId: modelId } : kept);
      res.json({ success: true, extractionModelId: modelId || null });
    } catch (err) {
      res.status(500).json({ error: messageOf(err) });
    }
  }));

  router.get('/extractor', asyncRoute(async (req, res) => {
    const record = await db.accounts.getUserById(userOf(req).id);
    res.json({ extractionModelId: record?.extractionModelId ?? null });
  }));

  router.get('/hf-size', asyncRoute(async (req, res) => {
    try {
      const repo = queryText(req, 'repo');
      if (!repo) return res.status(400).json({ error: 'repo is required' });
      const revision = queryText(req, 'revision');
      const user = userOf(req);
      const resolved = await credentialService.resolveCredentials(user.id, 'huggingface');
      res.json(await getHfModelSize(repo, revision, resolved.env.HF_TOKEN));
    } catch (err) {
      res.status(failedWith(err)).json({ error: statusOf(err) === 404 ? `Model or revision not found: ${queryText(req, 'repo') ?? ''}@${queryText(req, 'revision') || 'main'}` : messageOf(err) });
    }
  }));

  router.get('/search', asyncRoute(async (req, res) => {
    try {
      const q = queryText(req, 'q') || '';
      const appType = queryText(req, 'appType');
      const results = appType === 'tabbyapi'
        ? await getExl3ModelCollection(q)
        : appType === 'radiance' ? await searchRadianceModels(q)
          : appType === 'vllm' ? await searchVllmModels(q) : await searchHfModels(q, { limit: 20 });
      res.json(results);
    } catch (err) {
      res.status(failedWith(err)).json({ error: messageOf(err) });
    }
  }));

  router.get('/local-search', asyncRoute(async (req, res) => {
    const vendor = queryText(req, 'vendor');
    if (vendor !== 'nvidia' && vendor !== 'amd') {
      return res.status(400).json({ error: 'vendor must be nvidia or amd' });
    }
    const q = queryText(req, 'q') || '';
    const machineId = queryText(req, 'machineId');
    if (!machineId) return res.status(400).json({ error: 'machineId is required' });
    const byFormat = async (format: WeightsFormat) => {
      if (format === 'exl3') return (await getExl3ModelCollection(q)).map((m) => ({ id: m.id, downloads: m.downloads }));
      if (format === 'rad') return (await searchRadianceModels(q)).map((m) => ({ id: m.id, likes: m.likes, ...(m.pipeline ? { pipeline: m.pipeline } : {}) }));
      return (await searchVllmModels(q)).map((m) => ({ id: m.id, downloads: m.downloads, likes: m.likes }));
    };
    const readMachine = deps.machines
      ? deps.machines.listDownloadedModels(principalFrom(req), machineId)
      : Promise.resolve({ ok: false as const, error: NO_MACHINES_HERE });
    const [machine, ...searched] = await Promise.all([
      readMachine,
      ...localSearchSources(vendor).map((source) => byFormat(source.format).then(
        (results) => ({ source: { ...source, results } }),
        (err: unknown) => ({ unsearched: { engine: source.engine, problem: messageOf(err) } }),
      )),
    ]);
    const catalogue: LocalSource[] = searched.flatMap((search) => ('source' in search ? [search.source] : []));
    const kept = localModelsSource(machine.ok ? machine.value.models : [], vendor, q, catalogue);
    const answer: LocalSearchAnswer = {
      candidates: mergeLocalCandidates([...kept.sources, ...catalogue]),
      unnamed: kept.unnamed,
      ...(machine.ok ? {} : { machineUnread: machine.error }),
      unsearched: searched.flatMap((search) => ('unsearched' in search ? [search.unsearched] : [])),
    };
    res.json(answer);
  }));

  const ofModelRepo = (read: (repo: string, token: string | undefined) => Promise<unknown>) => asyncRoute(async (req, res) => {
    try {
      const repo = queryText(req, 'repo');
      if (!repo) return res.status(400).json({ error: 'repo is required' });
      const resolved = await credentialService.resolveCredentials(userOf(req).id, 'huggingface');
      res.json(await read(repo, resolved.env.HF_TOKEN));
    } catch (err) {
      res.status(failedWith(err)).json({ error: statusOf(err) === 404 ? `Model not found: ${queryText(req, 'repo') ?? ''}` : messageOf(err) });
    }
  });

  router.get('/rad-files', ofModelRepo(getRadFiles));

  router.get('/hf-branches', ofModelRepo(getHfModelBranches));

  return router;
}
