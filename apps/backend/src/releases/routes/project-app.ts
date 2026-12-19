import { Router, type Request, type Response } from 'express';
import { asyncRoute } from '../../platform/index.js';
import { reachedIn, type ProjectReach } from '../../projects/index.js';
import type { ProjectAppService } from '../services/ProjectAppService.js';

export interface ProjectAppRouterDeps {
  apps: Pick<ProjectAppService, 'app' | 'open'>;
  projectReach: ProjectReach;
}

export function projectAppRouter(deps: ProjectAppRouterDeps): Router {
  const router = Router();
  const reached = reachedIn(deps.projectReach);

  router.get('/:id/app', asyncRoute(async (req: Request, res: Response) => {
    const project = await reached(req, res, 'change');
    if (!project) return;
    res.json({ app: (await deps.apps.app(project)) ?? null });
  }));

  router.post('/:id/app/open', asyncRoute(async (req: Request, res: Response) => {
    const project = await reached(req, res, 'change');
    if (!project) return;
    const mode = (req.body as { mode?: unknown } | undefined)?.mode;
    if (mode !== 'local' && mode !== 'public') return res.status(400).json({ error: 'mode is local (this machine) or public (anyone with the address)' });
    const opened = await deps.apps.open(project, mode);
    if ('error' in opened) return res.status(opened.status).json({ error: opened.error });
    return res.json({ app: opened });
  }));

  return router;
}
