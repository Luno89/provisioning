import { Router, type Request, type Response } from 'express';
import { asyncRoute, principalFrom, trimmedText } from '../../platform/index.js';
import { reachedIn } from './reached.js';
import type { ProjectReach } from '../lib/project-reach.js';
import type { TalkService } from '../services/TalkService.js';

export interface ProjectTalkRouterDeps {
  talk: Pick<TalkService, 'kept' | 'search'>;
  projectReach: ProjectReach;
}

export function projectTalkRouter({ talk, projectReach }: ProjectTalkRouterDeps): Router {
  const router = Router();
  const reached = reachedIn(projectReach);

  router.get('/:id/kept', asyncRoute(async (req: Request, res: Response) => {
    const project = await reached(req, res, 'see');
    if (!project) return;
    res.json({ kept: await talk.kept(principalFrom(req), project.id) });
  }));

  router.get('/:id/talk/search', asyncRoute(async (req: Request, res: Response) => {
    const project = await reached(req, res, 'see');
    if (!project) return;
    const words = trimmedText(req.query.q);
    if (!words) return res.status(400).json({ error: 'Say what to look for.' });
    return res.json(await talk.search(principalFrom(req), project.id, words));
  }));

  return router;
}
