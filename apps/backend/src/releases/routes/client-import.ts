import { Router, type Response } from 'express';
import { asyncRoute } from '../../platform/index.js';
import { reachedIn, type ProjectReach } from '../../projects/index.js';
import type { ClientImportService, ImportOutcome } from '../services/ClientImportService.js';

export interface ClientImportRouterDeps {
  imports: Pick<ClientImportService, 'view' | 'upload' | 'startFresh'>;
  projectReach: ProjectReach;
}

const answer = <T>(res: Response, outcome: ImportOutcome<T>, status = 200) =>
  (outcome.ok ? res.status(status).json(outcome.value) : res.status(outcome.status).json({ error: outcome.error }));

export function clientImportRouter(deps: ClientImportRouterDeps): Router {
  const router = Router();
  const reached = reachedIn(deps.projectReach, 'You have no project with that id');

  router.get('/:id/import', asyncRoute(async (req, res) => {
    const project = await reached(req, res, 'change');
    if (!project) return;
    return answer(res, await deps.imports.view(project.ownerId, project.id));
  }));

  router.put('/:id/import', asyncRoute(async (req, res) => {
    const project = await reached(req, res, 'change');
    if (!project) {
      req.resume();
      return;
    }
    const outcome = await deps.imports.upload(project.ownerId, project.id, { mode: req.query.mode ?? 'copy', bytes: Number(req.headers['content-length']), body: req });
    if (!outcome.ok && !req.readableEnded) req.resume();
    return answer(res, outcome, 201);
  }));

  router.delete('/:id/import', asyncRoute(async (req, res) => {
    const project = await reached(req, res, 'change');
    if (!project) return;
    return answer(res, await deps.imports.startFresh(project.ownerId, project.id));
  }));

  return router;
}
