import { Router, type Request, type Response } from 'express';
import { asyncRoute, principalFrom } from '../../platform/index.js';
import type { ActionDecision, ActionService } from '../services/ActionService.js';

export interface ActionsRouterDeps {
  actions: ActionService;
}

const userOf = (req: Request): { id: string } =>
  (req as unknown as { user: { id: string } }).user;

const answer = (res: Response, decided: ActionDecision) =>
  (decided.ok ? res.json(decided.proposal) : res.status(decided.status).json({ error: decided.error, ...('proposal' in decided ? { proposal: decided.proposal } : {}) }));

export function actionsRouter(deps: ActionsRouterDeps): Router {
  const router = Router();

  router.get('/', asyncRoute(async (req, res) => {
    const text = (key: string) => (typeof req.query[key] === 'string' ? req.query[key] as string : undefined);
    res.json(await deps.actions.list(userOf(req).id, { conversationId: text('conversationId'), treeId: text('treeId') }));
  }));

  router.post('/:id/apply', asyncRoute(async (req, res) => {
    answer(res, await deps.actions.apply(userOf(req).id, String(req.params.id ?? ''), principalFrom(req)));
  }));

  router.get('/:id/progress', asyncRoute(async (req, res) => {
    const progress = await deps.actions.progress(userOf(req).id, String(req.params.id ?? ''));
    if (!progress) return res.status(404).json({ error: 'nothing that card started is being followed' });
    res.json(progress);
  }));

    router.post('/:id/reject', asyncRoute(async (req, res) => {
    answer(res, await deps.actions.reject(userOf(req).id, String(req.params.id ?? '')));
  }));

  return router;
}
