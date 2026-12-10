import { Router, type Request } from 'express';
import type { Server as SocketServer } from 'socket.io';
import { ignore } from '@koala/engine-core/failures';
import { asyncRoute, at, type Database, type DeploymentMetadata, listAt, principalFrom } from '../../platform/index.js';
import { APP_SETTINGS_SCHEMAS, NO_WEB_UI_APP_TYPES } from '../lib/app-schemas.js';
import { appSsoOf } from '../lib/app-sso.js';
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
import type { TemporalBridge } from '../services/TemporalBridge.js';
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
  appOAuthClients?: Pick<AppOAuthClients, 'info' | 'list' | 'create' | 'revoke' | 'revokeForDeployment'> | undefined;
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
      message: 'Deployment started',
      deploymentName: asked.request.name,
      id: info.resourceId,
      workflowId: info.id,
      state: 'running',
    });
  }));

  router.delete('/:id', asyncRoute(async (req, res) => {
    const dep = await appService.getById(idOf(req), userOf(req).id);
    if (!dep) return res.status(404).json({ error: 'Deployment not found' });
    if (deps.appOAuthClients) {
      await deps.appOAuthClients.revokeForDeployment(dep.id).catch(ignore('the deployment is being destroyed, so any leftover OAuth client can no longer reach a removed host'));
    }
    const info = await temporalBridge.destroyApp(idOf(req));
    return res.status(202).json({
      message: 'Destroying app',
      deploymentId: idOf(req),
      workflowId: info.id,
      state: 'running',
    });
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

  router.put('/:id/public-access', asyncRoute(async (req, res) => {
    try {
      if (!(await appService.getById(idOf(req), userOf(req).id))) return res.status(404).json({ error: 'Deployment not found' });
      const access = at(req.body, 'access');
      if (access !== 'private' && access !== 'public') return res.status(400).json({ error: 'access must be "private" or "public"' });
      res.json(await appExposureService.setPublicAccess(idOf(req), access));
    } catch (err) {
      res.status(500).json({ error: (err as Error).message });
    }
  }));

  router.get('/:id/oauth-clients', asyncRoute(async (req, res) => {
    const dep = await appService.getById(idOf(req), userOf(req).id);
    if (!dep) return res.status(404).json({ error: 'Deployment not found' });
    const sso = appSsoOf(dep.appType);
    if (!deps.appOAuthClients) return res.json({ clients: [], supported: false, sso });
    try {
      const clients = (await deps.appOAuthClients.list(dep.id)).filter((client) => client.kind === 'app-api');
      return res.json({ clients, supported: true, sso, ...deps.appOAuthClients.info(dep.id) });
    } catch (err) {
      const status = err instanceof AppOAuthClientError ? err.status : 502;
      return res.status(status).json({ error: (err as Error).message });
    }
  }));

  router.post('/:id/oauth-clients', asyncRoute(async (req, res) => {
    const dep = await appService.getById(idOf(req), userOf(req).id);
    if (!dep) return res.status(404).json({ error: 'Deployment not found' });
    if (!deps.appOAuthClients) return res.status(503).json({ error: 'OAuth API clients require an instance connected to Koala root.' });
    const rawName = at(req.body, 'name');
    const name = typeof rawName === 'string' ? rawName.trim() : '';
    if (!name || name.length > 80) return res.status(400).json({ error: 'name must be 1 to 80 characters' });
    try {
      const created = await deps.appOAuthClients.create({ deploymentId: dep.id, kind: 'app-api', name });
      return res.status(201).set('Cache-Control', 'no-store').json(created);
    } catch (err) {
      const status = err instanceof AppOAuthClientError ? err.status : 502;
      return res.status(status).json({ error: (err as Error).message });
    }
  }));

  router.delete('/:id/oauth-clients/:clientId', asyncRoute(async (req, res) => {
    const dep = await appService.getById(idOf(req), userOf(req).id);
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
      const status = err instanceof AppOAuthClientError ? err.status : 502;
      return res.status(status).json({ error: (err as Error).message });
    }
  }));

  router.patch('/:id/modules', asyncRoute(async (req, res) => {
    const modules = at(req.body, 'modules');
    if (!Array.isArray(modules) || !modules.every((m) => typeof m === 'string')) return res.status(400).json({ error: 'modules must be a list of module names' });
    res.status(202).json(await appService.updateModules(idOf(req), listAt(modules).map(String), userOf(req).id, io));
  }));

  router.patch('/:id/storage', asyncRoute(async (req, res) => {
    try {
      if (!(await appService.getById(idOf(req), userOf(req).id))) return res.status(404).json({ error: 'Deployment not found' });
      const storage = at(req.body, 'storage');
      if (!isTexts(storage)) return res.status(400).json({ error: 'storage must be an object of sizes' });
      const info = await temporalBridge.resizeDisk(idOf(req), storage);
      res.status(202).json({
        message: 'Resize started',
        deploymentId: idOf(req),
        workflowId: info.id,
        state: 'running',
      });
    } catch (err) {
      res.status(503).json({ error: `Temporal resize disk unavailable: ${(err as Error).message}` });
    }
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
    const current = await appService.getById(idOf(req), userOf(req).id);
    if (!current) return res.status(404).json({ error: 'Deployment not found' });
    const read = deploymentConfigPatch(req.body);
    if ('problem' in read) return res.status(400).json({ error: read.problem });
    const patch: Partial<DeploymentMetadata> = read.patch;
    const gpus = gpuChangeRefusal(current as Record<string, unknown>, patch as Record<string, unknown>, await clusterService.getById(current.clusterId, principalFrom(req)));
    if (gpus && 'refused' in gpus) return res.status(400).json({ error: gpus.refused });
    if (gpus && current.appType === 'vllm') patch.vllmGpuVendor = gpus.vendor;
    const tools = await toolCalling.change(current, patch, { ownerId: userOf(req).id });
    if (tools && 'problem' in tools) return res.status(400).json({ error: tools.problem });
    if (tools) Object.assign(patch, tools);
    try {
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
      res.status(202).json({
        message: 'Config updated, sync started',
        deploymentId: idOf(req),
        workflowId: info.id,
        state: 'running',
      });
    } catch (err) {
      res.status(503).json({ error: `Temporal config update unavailable: ${(err as Error).message}` });
    }
  }));

  return router;
}
