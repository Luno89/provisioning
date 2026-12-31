import { Router, type Response } from 'express';
import { asyncRoute, PROJECT_ASKS, type ProjectMetadata } from '../../platform/index.js';
import { reachedIn, type ProjectReach } from '../../projects/index.js';
import type { CustomizationsOutcome, CustomizationsService } from '../services/CustomizationsService.js';

export interface CustomizationsRouterDeps {
  customizations: Pick<CustomizationsService, 'drift' | 'propose'>;
  channelOf(project: ProjectMetadata): Promise<string | undefined>;
  projectReach: ProjectReach;
}

const answer = <T>(res: Response, outcome: CustomizationsOutcome<T>, status = 200) =>
  (outcome.ok ? res.status(status).json(outcome.value) : res.status(outcome.status).json({ error: outcome.error }));

export function customizationsRouter(deps: CustomizationsRouterDeps): Router {
  const router = Router();
  const reached = reachedIn(deps.projectReach, 'You have no project with that id');

  router.get('/:id/customizations', asyncRoute(async (req, res) => {
    const project = await reached(req, res, PROJECT_ASKS.readLiveChanges);
    if (!project) return;
    return answer(res, await deps.customizations.drift(project.ownerId, project.id));
  }));

  router.post('/:id/customizations/adopt', asyncRoute(async (req, res) => {
    const project = await reached(req, res, PROJECT_ASKS.adoptLiveChanges);
    if (!project) return;
    const channel = await deps.channelOf(project);
    return answer(res, await deps.customizations.propose(project.ownerId, project.id, req.body, channel ? { conversationId: channel } : {}), 201);
  }));

  return router;
}
