import { Router, type Request, type Response } from 'express';
import { asyncRoute, fieldsOf, PROJECT_ASKS } from '../../platform/index.js';
import type { GroveRef } from '../lib/grove-view.js';
import type { ProjectReach } from '../lib/project-reach.js';
import type { GroveItemService, ItemOutcome } from '../services/GroveItemService.js';
import { idOf, reachIn, type GroveStore } from './grove-reach.js';
import { reachedIn } from './reached.js';

export interface BoardRouterDeps {
  db: GroveStore;
  items: Pick<GroveItemService, 'addEpic' | 'addStory' | 'setPoints' | 'turnPoints'>;
  projectReach: ProjectReach;
  changed: (ownerId: string) => void;
}

export function boardRouter({ db, items, projectReach, changed }: BoardRouterDeps): Router {
  const router = Router();
  const reached = reachedIn(projectReach);

  const answer = (res: Response, ownerId: string, outcome: ItemOutcome<unknown>, status: 200 | 201) => {
    if (!outcome.ok) return res.status(outcome.status).json({ error: outcome.error });
    changed(ownerId);
    return res.status(status).json(outcome.value);
  };

  const worked = async (req: Request, res: Response, ref: GroveRef, missing: string, status: 200 | 201, act: (ownerId: string) => Promise<ItemOutcome<unknown>>) => {
    const held = await reachIn(db, req, ref, PROJECT_ASKS.workBoard, missing);
    if ('status' in held) return res.status(held.status).json({ error: held.error });
    return answer(res, held.ownerId, await act(held.ownerId), status);
  };

  router.post('/trees/:id/epics', asyncRoute((req: Request, res: Response) =>
    worked(req, res, { tree: idOf(req) }, 'There is no such plan.', 201, (ownerId) => items.addEpic(ownerId, idOf(req), fieldsOf(req.body)))));

  router.post('/branches/:id/stories', asyncRoute((req: Request, res: Response) =>
    worked(req, res, { branch: idOf(req) }, 'There is no such epic.', 201, (ownerId) => items.addStory(ownerId, idOf(req), fieldsOf(req.body)))));

  router.put('/leaves/:id/points', asyncRoute((req: Request, res: Response) =>
    worked(req, res, { leaf: idOf(req) }, 'There is no such story.', 200, (ownerId) => items.setPoints(ownerId, idOf(req), fieldsOf(req.body).points))));

  router.put('/projects/:id/points', asyncRoute(async (req: Request, res: Response) => {
    const project = await reached(req, res, PROJECT_ASKS.workBoard);
    if (!project) return undefined;
    return answer(res, project.ownerId, await items.turnPoints(project.id, fieldsOf(req.body).on), 200);
  }));

  return router;
}
