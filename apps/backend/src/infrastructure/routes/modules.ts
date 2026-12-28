import { asyncRoute } from '../../platform/index.js';
import { Router } from 'express';
import { isAppTypeName } from '../lib/custom-modules.js';
import type { GitModuleService } from '../services/GitModuleService.js';

export interface ModulesRouterDeps {
  gitModuleService: Pick<GitModuleService, 'listAvailableModules'>;
}

export function modulesRouter(deps: ModulesRouterDeps): Router {
  const { gitModuleService } = deps;
  const router = Router();

  router.get('/', asyncRoute(async (req, res) => {
    const { appType } = req.query;
    if (appType !== undefined && !isAppTypeName(appType)) return res.status(400).json({ error: 'appType must be the name of an app type' });
    return res.json(await gitModuleService.listAvailableModules(appType));
  }));

  return router;
}
