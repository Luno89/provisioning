import { Router } from 'express';
import { asyncRoute, fieldsOf, principalFrom, PROJECT_ASKS } from '../../platform/index.js';
import { groveSeenBy } from '../lib/grove-view.js';
import type { GroveDeletionService } from '../services/GroveDeletionService.js';
import type { GroveOrderService } from '../services/GroveOrderService.js';
import { idOf, reachIn, userOf, type GroveStore } from './grove-reach.js';

export interface BranchesRouterDeps {
  db: GroveStore;
  deletion: Pick<GroveDeletionService, 'deleteBranch'>;
  order: Pick<GroveOrderService, 'orderStories'>;
  changed?: ((ownerId: string) => void) | undefined;
}

export function branchesRouter(deps: BranchesRouterDeps): Router {
  const router = Router();

  router.get('/', asyncRoute(async (req, res) => {
    const { branches } = groveSeenBy(principalFrom(req), { projects: await deps.db.getProjects(), trees: await deps.db.getTrees(), branches: await deps.db.getBranches(), leaves: [] });
    res.json([...branches].sort((a, b) => b.updatedAt.localeCompare(a.updatedAt)));
  }));

  router.put('/:id/order', asyncRoute(async (req, res) => {
    const reached = await reachIn(deps.db, req, { branch: idOf(req) }, PROJECT_ASKS.workBoard,'Feature not found');
    if ('status' in reached) return res.status(reached.status).json({ error: reached.error });
    const outcome = await deps.order.orderStories(reached.ownerId, idOf(req), fieldsOf(req.body).leafIds);
    if (!outcome.ok) return res.status(outcome.status).json({ error: outcome.error });
    deps.changed?.(reached.ownerId);
    res.json(outcome.value);
  }));

  router.delete('/:id', asyncRoute(async (req, res) => {
    const outcome = await deps.deletion.deleteBranch(userOf(req).id, idOf(req));
    if (!outcome.ok) return res.status(outcome.status).json({ error: outcome.error });
    res.json({ success: true, stoppedRun: outcome.value.stoppedRun, deleted: outcome.value.scope });
  }));

  return router;
}
