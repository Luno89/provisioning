import { Router, type Request, type Response } from 'express';
import type { Server as SocketServer } from 'socket.io';
import { asyncRoute, at, authorize, routeId, signedInUser, type AskWaiting, type Database, type DeploymentMetadata, listAt, principalFrom } from '../../platform/index.js';
import { APP_SETTINGS_SCHEMAS, NO_WEB_UI_APP_TYPES } from '../lib/app-schemas.js';
import { appSsoOf } from '../lib/app-sso.js';
import { withoutDeploymentSecrets } from '../lib/deployment-secrets.js';
import { validateAppSettings } from '../lib/app-settings-schema.js';
import { resourcePlanOf } from '../services/resource-plan.js';
import { deployedSpecOf, visibleAppSpecs } from '../lib/app-spec.js';
import { appVolumesOf, storageChangeRefusal, volumesMade, type AppVolume } from '../lib/app-volumes.js';
import { resizeAskedOf } from '../lib/app-jobs.js';
import { notModuleName } from '../lib/custom-modules.js';
import { deploymentConfigPatch, isTexts } from '../lib/deployment-config.js';
import { pinnedBuildRefusal, unnamedModelRefusal } from '../lib/deploy-request.js';
import { withdrawnAppRefusal } from '../lib/withdrawn-apps.js';
import { gpuChangeRefusal } from '../lib/cluster-gpus.js';
import type { AppService } from '../services/AppService.js';
import type { ClusterService } from '../services/ClusterService.js';
import type { AppExposureService } from '../services/AppExposureService.js';
import type { TemporalBridge, WorkflowDeal } from '../services/TemporalBridge.js';
import type { ToolCallParsers } from '../../models/index.js';
import { AppOAuthClientError, type AppOAuthClients } from '../../instances/index.js';

export interface DeploymentsRouterDeps {
  appService: AppService;
  clusterService: Pick<ClusterService, 'getById'>;
  appExposureService: AppExposureService;
  temporalBridge: TemporalBridge;
  toolCalling: Pick<ToolCallParsers, 'change'>;
  db: Database;
  io: SocketServer;
  appOAuthClients?: Pick<AppOAuthClients, 'info' | 'list' | 'create' | 'revoke'> | undefined;
}

const oauthClientFailure = (res: Response, err: unknown) => {
  if (err instanceof AppOAuthClientError) return res.status(err.status).json({ error: err.message });
  throw err;
};

export function deploymentsRouter(deps: DeploymentsRouterDeps): Router {
  const { appService, clusterService, appExposureService, temporalBridge, toolCalling, db, io } = deps;
  const router = Router();
  router.use((_req, res, next) => {
    const send = res.json.bind(res);
    res.json = (body?: unknown) => send(withoutDeploymentSecrets(body));
    next();
  });

  router.get('/', asyncRoute(async (req, res) => {
    const apps = await appService.getAll(signedInUser(req).id);
    const specs = await db.infrastructure.getAppSpecs();
    res.json(apps.map(({ held, ...app }) => ({ ...app, volumes: appVolumesOf(app, deployedSpecOf(specs, app), resizeAskedOf(app), held), can: mayRun(req, app).allowed ? ['run'] : [] })));
  }));

  const storageRefusal = async (dep: DeploymentMetadata, asked: Record<string, string>): Promise<string | undefined> => {
    const spec = deployedSpecOf(await db.infrastructure.getAppSpecs(), dep);
    let volumes: AppVolume[];
    try {
      volumes = appVolumesOf(dep, spec, {}, await appService.disksOf(dep));
    } catch {
      volumes = volumesMade(dep, spec).map(({ key }) => ({ key }));
    }
    return storageChangeRefusal(dep.name, volumes, asked);
  };

  router.get('/catalogue', asyncRoute(async (req, res) => {
    const specs = visibleAppSpecs(await db.infrastructure.getAppSpecs(), signedInUser(req).id);
    res.json(specs.map((s) => ({ ...s, deploysFromSpec: Boolean(s.spec) })));
  }));

  router.post('/', asyncRoute(async (req, res) => {
    const user = signedInUser(req);
    const asked: Record<string, unknown> = typeof req.body === 'object' && req.body !== null ? req.body as Record<string, unknown> : {};
    const targetCluster = await clusterService.getById(String(asked.clusterId ?? ''), principalFrom(req), 'deploy-to');
    if (!targetCluster) return res.status(404).json({ error: 'Cluster not found' });
    const info = await temporalBridge.deployApp(asked, user?.id);
    res.status(202).json({
      message: info.waiting ? 'Deployment asked for; it starts when Temporal answers' : 'Deployment started',
      deploymentName: asked.name,
      id: info.resourceId,
      workflowId: info.id,
      ...stateOf(info),
    });
  }));

  router.post('/plan', asyncRoute(async (req, res) => {
    const targetCluster = await clusterService.getById(String((req.body as { clusterId?: unknown } | undefined)?.clusterId ?? ''), principalFrom(req), 'deploy-to');
    if (!targetCluster) return res.status(404).json({ error: 'Cluster not found' });
    return res.json(await temporalBridge.planDeploy(req.body as Record<string, unknown>, signedInUser(req).id));
  }));

  const runnable = async (req: Request, res: Response): Promise<DeploymentMetadata | undefined> => {
    const dep = await appService.getById(routeId(req), signedInUser(req).id);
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
    const removeModel = at(req.body, 'removeModel') === true || req.query.removeModel === 'true';
    const info = removeModel
      ? await temporalBridge.destroyApp(routeId(req), { removeModel: true })
      : await temporalBridge.destroyApp(routeId(req));
    return res.status(202).json({
      message: info.waiting ? 'Removal asked for; it starts when Temporal answers' : 'Destroying app',
      deploymentId: routeId(req),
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
    const signIns = await appService.signIns(routeId(req), signedInUser(req).id);
    if (!signIns) return res.status(404).json({ error: 'Deployment not found' });
    return res.set('Cache-Control', 'no-store').json({ signIns });
  }));
  router.post('/:id/sign-in/again', asyncRoute(async (req, res) => {
    const dep = await runnable(req, res);
    if (!dep) return undefined;
    return res.status(202).json(await appExposureService.signInAgain(dep.id));
  }));
  router.get('/:id/helm',asyncRoute(async (req, res) => res.json({ content: await appService.getHelmStatus(routeId(req), signedInUser(req).id) })));
  router.get('/:id/diagnostics', asyncRoute(async (req, res) => res.json({ content: await appService.getDiagnostics(routeId(req), signedInUser(req).id) })));
  router.get('/:id/pods', asyncRoute(async (req, res) => {
    try { res.json(await appService.listPods(routeId(req), signedInUser(req).id)); } catch { res.status(500).json({ error: 'Failed to list pods' }); }
  }));

  router.post('/:id/expose', asyncRoute(async (req, res) => {
    try {
      const dep = await runnable(req, res);
      if (!dep) return undefined;
      if (NO_WEB_UI_APP_TYPES.has(dep.appType ?? '')) {
        return res.status(400).json({
          error: `"${dep.appType}" has no HTTP interface to expose — players connect directly to the cluster node on its game port.`,
        });
      }
      const mode = at(req.body, 'mode') === 'local' ? 'local' : 'public';
      const result = mode === 'local' ? await appExposureService.exposeLocal(routeId(req)) : await appExposureService.exposePublic(routeId(req));
      res.json(result);
    } catch (err) { res.status(500).json({ error: (err as Error).message }); }
  }));
  router.post('/:id/unexpose', asyncRoute(async (req, res) => {
    try {
      if (!(await runnable(req, res))) return undefined;
      const mode = at(req.body, 'mode') === 'local' ? 'local' : 'public';
      const result = mode === 'local' ? await appExposureService.unexposeLocal(routeId(req)) : await appExposureService.unexposePublic(routeId(req));
      res.json(result);
    } catch (err) { res.status(500).json({ error: (err as Error).message }); }
  }));
  router.patch('/:id/exposure-path', asyncRoute(async (req, res) => {
    try {
      if (!(await runnable(req, res))) return undefined;
      const path = at(req.body, 'path');
      if (typeof path !== 'string') return res.status(400).json({ error: 'path must be text' });
      res.json(await appExposureService.updateExposurePath(routeId(req), path));
    } catch (err) {
      res.status(500).json({ error: (err as Error).message });
    }
  }));

  router.put('/:id/public-access', asyncRoute(async (req, res) => {
    try {
      if (!(await appService.getById(routeId(req), signedInUser(req).id))) return res.status(404).json({ error: 'Deployment not found' });
      const access = at(req.body, 'access');
      if (access !== 'private' && access !== 'public') return res.status(400).json({ error: 'access must be "private" or "public"' });
      res.json(await appExposureService.setPublicAccess(routeId(req), access));
    } catch (err) {
      res.status(500).json({ error: (err as Error).message });
    }
  }));

  router.get('/:id/oauth-clients', asyncRoute(async (req, res) => {
    const dep = await appService.getById(routeId(req), signedInUser(req).id);
    if (!dep) return res.status(404).json({ error: 'Deployment not found' });
    const sso = appSsoOf(dep.appType);
    if (!deps.appOAuthClients) return res.json({ clients: [], supported: false, sso });
    try {
      const clients = (await deps.appOAuthClients.list(dep.id)).filter((client) => client.kind === 'app-api');
      return res.json({ clients, supported: true, sso, ...deps.appOAuthClients.info(dep.id) });
    } catch (err) {
      return oauthClientFailure(res, err);
    }
  }));

  router.post('/:id/oauth-clients', asyncRoute(async (req, res) => {
    const dep = await appService.getById(routeId(req), signedInUser(req).id);
    if (!dep) return res.status(404).json({ error: 'Deployment not found' });
    if (!deps.appOAuthClients) return res.status(503).json({ error: 'OAuth API clients require an instance connected to Koala root.' });
    const rawName = at(req.body, 'name');
    const name = typeof rawName === 'string' ? rawName.trim() : '';
    if (!name || name.length > 80) return res.status(400).json({ error: 'name must be 1 to 80 characters' });
    try {
      const created = await deps.appOAuthClients.create({ deploymentId: dep.id, kind: 'app-api', name });
      return res.status(201).set('Cache-Control', 'no-store').json(created);
    } catch (err) {
      return oauthClientFailure(res, err);
    }
  }));

  router.delete('/:id/oauth-clients/:clientId', asyncRoute(async (req, res) => {
    const dep = await appService.getById(routeId(req), signedInUser(req).id);
    if (!dep) return res.status(404).json({ error: 'Deployment not found' });
    if (!deps.appOAuthClients) return res.status(503).json({ error: 'OAuth API clients require an instance connected to Koala root.' });
    const clientId = String(req.params.clientId ?? '').trim();
    if (!clientId) return res.status(400).json({ error: 'clientId is required' });
    try {
      const owned = (await deps.appOAuthClients.list(dep.id)).some((client) => client.clientId === clientId && client.kind === 'app-api');
      if (!owned) return res.status(404).json({ error: 'OAuth client not found' });
      await deps.appOAuthClients.revoke(clientId);
      return res.json({ revoked: true });
    } catch (err) {
      return oauthClientFailure(res, err);
    }
  }));

  router.patch('/:id/modules', asyncRoute(async (req, res) => {
    if (!(await runnable(req, res))) return undefined;
    const modules = at(req.body, 'modules');
    if (!Array.isArray(modules) || !modules.every((m) => typeof m === 'string')) return res.status(400).json({ error: 'modules must be a list of module names' });
    const wrongName = notModuleName(modules);
    if (wrongName) return res.status(400).json({ error: wrongName });
    res.status(202).json(await appService.updateModules(routeId(req), listAt(modules).map(String), signedInUser(req).id, io));
  }));

  router.patch('/:id/storage', asyncRoute(async (req, res) => {
    const current = await runnable(req, res);
    if (!current) return undefined;
    const storage = at(req.body, 'storage');
    if (!isTexts(storage)) return res.status(400).json({ error: 'storage must be an object of sizes' });
    const refused = await storageRefusal(current, storage);
    if (refused) return res.status(400).json({ error: refused });
    const info = await temporalBridge.resizeDisk(routeId(req), storage);
    return res.status(202).json({
      message: info.waiting ? 'Resize asked for; it starts when Temporal answers' : 'Resize started',
      deploymentId: routeId(req),
      workflowId: info.id,
      ...stateOf(info),
    });
  }));

  router.get('/:id/resource-plan', asyncRoute(async (req, res) => {
    const dep = await appService.getById(routeId(req), signedInUser(req).id);
    if (!dep) return res.status(404).json({ error: 'Deployment not found' });
    res.json(await resourcePlanOf(dep, {
      modelSize: async (model, revision, token) => (await import('../lib/huggingface.js')).getHfModelSize(model, revision, token),
      clusterOf: (clusterId) => clusterService.getById(clusterId, principalFrom(req)),
    }));
  }));

  router.patch('/:id/config', asyncRoute(async (req, res) => {
    const current = await runnable(req, res);
    if (!current) return undefined;
    const withdrawn = withdrawnAppRefusal(current.appType);
    if (withdrawn) return res.status(400).json({ error: withdrawn });
    const read = deploymentConfigPatch(req.body);
    if ('problem' in read) return res.status(400).json({ error: read.problem });
    const resized = isTexts(read.patch.storage) ? await storageRefusal(current, read.patch.storage) : undefined;
    if (resized) return res.status(400).json({ error: resized });
    const pinned = pinnedBuildRefusal(current.appType, read.patch);
    if (pinned) return res.status(400).json({ error: pinned });
    const unnamed = unnamedModelRefusal(current.appType, { ...current, ...read.patch });
    if (unnamed) return res.status(400).json({ error: unnamed });
    const patch: Partial<DeploymentMetadata> = read.patch;
    const gpus = gpuChangeRefusal(current as Record<string, unknown>, patch as Record<string, unknown>, await clusterService.getById(current.clusterId, principalFrom(req)));
    if (gpus === 'none') patch.gpuResource = '';
    else if (gpus) {
      if ('refused' in gpus) return res.status(400).json({ error: gpus.refused });
      if (current.appType === 'vllm') patch.vllmGpuVendor = gpus.vendor;
      patch.gpuResource = gpus.resource;
    }
    const tools = await toolCalling.change(current, patch, { ownerId: signedInUser(req).id });
    if (tools && 'problem' in tools) return res.status(400).json({ error: tools.problem });
    if (tools) Object.assign(patch, tools);
    if (read.appSettings !== undefined) {
      const existing = await appService.getById(routeId(req), signedInUser(req).id);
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

    const info = await temporalBridge.updateConfigAndSync(routeId(req), patch);
    return res.status(202).json({
      message: info.waiting ? 'Config updated; the sync starts when Temporal answers' : 'Config updated, sync started',
      deploymentId: routeId(req),
      workflowId: info.id,
      ...stateOf(info),
    });
  }));

  return router;
}

const stateOf = (info: WorkflowDeal): { state: 'running' } | { state: 'waiting'; waiting: AskWaiting } =>
  info.waiting ? { state: 'waiting', waiting: info.waiting } : { state: 'running' };

const mayRun = (req: Request, dep: Pick<DeploymentMetadata, 'ownerId'>) => authorize(principalFrom(req), 'run', { kind: 'deployment', ownerId: dep.ownerId });
