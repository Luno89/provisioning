import { Router, type Request, type Response } from 'express';
import type { Server as SocketServer } from 'socket.io';
import { asyncRoute, at, authorize, type AskWaiting, type Database, type DeploymentMetadata, listAt, principalFrom } from '../../platform/index.js';
import { APP_SETTINGS_SCHEMAS, NO_WEB_UI_APP_TYPES } from '../lib/app-schemas.js';
import { deployRequestFrom } from '../lib/app-namespace.js';
import { withoutDeploymentSecrets } from '../lib/deployment-secrets.js';
import { validateAppSettings } from '../lib/app-settings-schema.js';
import { resourcePlanOf } from '../services/resource-plan.js';
import { visibleAppSpecs } from '../lib/app-spec.js';
import { deploymentConfigPatch, isTexts } from '../lib/deployment-config.js';
import { gpuChangeRefusal } from '../lib/cluster-gpus.js';
import type { AppService } from '../services/AppService.js';
import type { ClusterService } from '../services/ClusterService.js';
import type { AppExposureService } from '../services/AppExposureService.js';
import type { TemporalBridge, WorkflowDeal } from '../services/TemporalBridge.js';
import type { ToolCallParsers } from '../../models/index.js';

export interface DeploymentsRouterDeps {
  appService: AppService;
  clusterService: Pick<ClusterService, 'getById'>;
  appExposureService: AppExposureService;
  temporalBridge: TemporalBridge;
  toolCalling: Pick<ToolCallParsers, 'change'>;
  db: Database;
  io: SocketServer;
}

const idOf = (req: Request): string => String(req.params.id ?? '');

const userOf = (req: Request): { id: string; email: string } =>
  (req as unknown as { user: { id: string; email: string } }).user;

export function deploymentsRouter(deps: DeploymentsRouterDeps): Router {
  const { appService, clusterService, appExposureService, temporalBridge, toolCalling, db, io } = deps;
  const router = Router();
  router.use((_req, res, next) => {
    const send = res.json.bind(res);
    res.json = (body?: unknown) => send(withoutDeploymentSecrets(body));
    next();
  });

  router.get('/', asyncRoute(async (req, res) => res.json(await appService.getAll(userOf(req).id))));

  // The one place both koala (list_infrastructure's deployable field) and the deploy wizard read
  // "what's deployable" from — see lib/app-spec.ts's visibleAppSpecs (built-ins + this user's own).
  router.get('/catalogue', asyncRoute(async (req, res) => {
    const specs = visibleAppSpecs(await db.infrastructure.getAppSpecs(), userOf(req).id);
    res.json(specs.map((s) => ({ ...s, deploysFromSpec: Boolean(s.spec) })));
  }));

  router.post('/', asyncRoute(async (req, res) => {
    const user = userOf(req);
    const asked = deployRequestFrom(req.body);
    if ('problem' in asked) return res.status(400).json({ error: asked.problem });
    const targetCluster = await clusterService.getById(String(asked.request.clusterId ?? ''), principalFrom(req), 'deploy-to');
    if (!targetCluster) return res.status(404).json({ error: 'Cluster not found' });
    const info = await temporalBridge.deployApp(asked.request, user?.id);
    res.status(202).json({
      message: info.waiting ? 'Deployment asked for; it starts when Temporal answers' : 'Deployment started',
      deploymentName: asked.request.name,
      id: info.resourceId,
      workflowId: info.id,
      ...stateOf(info),
    });
  }));

  const runnable = async (req: Request, res: Response): Promise<DeploymentMetadata | undefined> => {
    const dep = await appService.getById(idOf(req), userOf(req).id);
    if (!dep) {
      res.status(404).json({ error: 'Deployment not found' });
      return undefined;
    }
    const may = mayRun(req, dep);
    if (may.allowed) return dep;
    res.status(may.status).json({ error: may.error });
    return undefined;
  };

  router.delete('/:id', asyncRoute(async (req, res) => {
    const dep = await runnable(req, res);
    if (!dep) return undefined;
    const info = await temporalBridge.destroyApp(idOf(req));
    return res.status(202).json({
      message: info.waiting ? 'Removal asked for; it starts when Temporal answers' : 'Destroying app',
      deploymentId: idOf(req),
      workflowId: info.id,
      ...stateOf(info),
    });
  }));

  router.post('/:id/ask', asyncRoute(async (req, res) => {
    const dep = await runnable(req, res);
    if (!dep) return undefined;
    const info = await temporalBridge.askAgain(dep.id);
    return res.status(202).json({ deploymentId: dep.id, workflowId: info.id, ...stateOf(info) });
  }));

  router.delete('/:id/ask', asyncRoute(async (req, res) => {
    const dep = await runnable(req, res);
    if (!dep) return undefined;
    const withdrawn = await temporalBridge.withdrawAsk(dep.id);
    if (withdrawn === 'nothing-asked') return res.status(409).json({ error: `${dep.name} has nothing asked that has not started` });
    return res.json({ withdrawn: true });
  }));

  router.get('/:id/sign-in', asyncRoute(async (req, res) => {
    const signIns = await appService.signIns(idOf(req), userOf(req).id);
    if (!signIns) return res.status(404).json({ error: 'Deployment not found' });
    return res.set('Cache-Control', 'no-store').json({ signIns });
  }));
  router.get('/:id/helm', asyncRoute(async (req, res) => res.json({ content: await appService.getHelmStatus(idOf(req), userOf(req).id) })));
  router.get('/:id/diagnostics', asyncRoute(async (req, res) => res.json({ content: await appService.getDiagnostics(idOf(req), userOf(req).id) })));
  router.get('/:id/pods', asyncRoute(async (req, res) => {
    try { res.json(await appService.listPods(idOf(req), userOf(req).id)); } catch { res.status(500).json({ error: 'Failed to list pods' }); }
  }));

  router.post('/:id/expose', asyncRoute(async (req, res) => {
    try {
      const dep = await appService.getById(idOf(req), userOf(req).id);
      if (!dep) return res.status(404).json({ error: 'Deployment not found' });
      if (NO_WEB_UI_APP_TYPES.has(dep.appType ?? '')) {
        return res.status(400).json({
          error: `"${dep.appType}" has no HTTP interface to expose — players connect directly to the cluster node on its game port.`,
        });
      }
      const mode = at(req.body, 'mode') === 'local' ? 'local' : 'public';
      const result = mode === 'local' ? await appExposureService.exposeLocal(idOf(req)) : await appExposureService.exposePublic(idOf(req));
      res.json(result);
    } catch (err) { res.status(500).json({ error: (err as Error).message }); }
  }));
  router.post('/:id/unexpose', asyncRoute(async (req, res) => {
    try {
      if (!(await appService.getById(idOf(req), userOf(req).id))) return res.status(404).json({ error: 'Deployment not found' });
      const mode = at(req.body, 'mode') === 'local' ? 'local' : 'public';
      const result = mode === 'local' ? await appExposureService.unexposeLocal(idOf(req)) : await appExposureService.unexposePublic(idOf(req));
      res.json(result);
    } catch (err) { res.status(500).json({ error: (err as Error).message }); }
  }));
  router.patch('/:id/exposure-path', asyncRoute(async (req, res) => {
    try {
      if (!(await appService.getById(idOf(req), userOf(req).id))) return res.status(404).json({ error: 'Deployment not found' });
      const path = at(req.body, 'path');
      if (typeof path !== 'string') return res.status(400).json({ error: 'path must be text' });
      res.json(await appExposureService.updateExposurePath(idOf(req), path));
    } catch (err) {
      res.status(500).json({ error: (err as Error).message });
    }
  }));

  router.patch('/:id/modules', asyncRoute(async (req, res) => {
    const modules = at(req.body, 'modules');
    if (!Array.isArray(modules) || !modules.every((m) => typeof m === 'string')) return res.status(400).json({ error: 'modules must be a list of module names' });
    res.status(202).json(await appService.updateModules(idOf(req), listAt(modules).map(String), userOf(req).id, io));
  }));

  router.patch('/:id/storage', asyncRoute(async (req, res) => {
    if (!(await runnable(req, res))) return undefined;
    const storage = at(req.body, 'storage');
    if (!isTexts(storage)) return res.status(400).json({ error: 'storage must be an object of sizes' });
    const info = await temporalBridge.resizeDisk(idOf(req), storage);
    return res.status(202).json({
      message: info.waiting ? 'Resize asked for; it starts when Temporal answers' : 'Resize started',
      deploymentId: idOf(req),
      workflowId: info.id,
      ...stateOf(info),
    });
  }));

  router.get('/:id/resource-plan', asyncRoute(async (req, res) => {
    const dep = await appService.getById(idOf(req), userOf(req).id);
    if (!dep) return res.status(404).json({ error: 'Deployment not found' });
    res.json(await resourcePlanOf(dep, {
      modelSize: async (model, revision, token) => (await import('../lib/huggingface.js')).getHfModelSize(model, revision, token),
      clusterOf: (clusterId) => clusterService.getById(clusterId, principalFrom(req)),
    }));
  }));

  router.patch('/:id/config', asyncRoute(async (req, res) => {
    const current = await runnable(req, res);
    if (!current) return undefined;
    const read = deploymentConfigPatch(req.body);
    if ('problem' in read) return res.status(400).json({ error: read.problem });
    const patch: Partial<DeploymentMetadata> = read.patch;
    const gpus = gpuChangeRefusal(current as Record<string, unknown>, patch as Record<string, unknown>, await clusterService.getById(current.clusterId, principalFrom(req)));
    if (gpus && 'refused' in gpus) return res.status(400).json({ error: gpus.refused });
    if (gpus && current.appType === 'vllm') patch.vllmGpuVendor = gpus.vendor;
    const tools = await toolCalling.change(current, patch, { ownerId: userOf(req).id });
    if (tools && 'problem' in tools) return res.status(400).json({ error: tools.problem });
    if (tools) Object.assign(patch, tools);
    if (read.appSettings !== undefined) {
      const existing = await appService.getById(idOf(req), userOf(req).id);
      const schema = APP_SETTINGS_SCHEMAS[existing?.appType ?? ''];
      if (!schema) {
        return res.status(400).json({ error: `App type "${existing?.appType}" has no settings schema` });
      }
      const { values, errors } = validateAppSettings(schema, read.appSettings);
      if (errors.length > 0) {
        return res.status(400).json({ error: 'Invalid settings', details: errors });
      }
      patch.appSettings = values;
    }

    const info = await temporalBridge.updateConfigAndSync(idOf(req), patch);
    return res.status(202).json({
      message: info.waiting ? 'Config updated; the sync starts when Temporal answers' : 'Config updated, sync started',
      deploymentId: idOf(req),
      workflowId: info.id,
      ...stateOf(info),
    });
  }));

  return router;
}

const stateOf = (info: WorkflowDeal): { state: 'running' } | { state: 'waiting'; waiting: AskWaiting } =>
  info.waiting ? { state: 'waiting', waiting: info.waiting } : { state: 'running' };

const mayRun = (req: Request, dep: Pick<DeploymentMetadata, 'ownerId'>) => authorize(principalFrom(req), 'run', { kind: 'deployment', ownerId: dep.ownerId });
