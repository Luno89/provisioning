import { Router, type Request } from 'express';
import { asyncRoute, fieldsOf, principalFrom, PROJECT_ASKS, trimmedText } from '../../platform/index.js';
import { groveSeenBy } from '../lib/grove-view.js';
import type { Leaf } from '../lib/leaves.js';
import type { GroveRunService } from '../services/GroveRunService.js';
import type { GroveDeletionService } from '../services/GroveDeletionService.js';
import { reachIn, type GroveStore } from './grove-reach.js';

export interface LeavesRouterDeps {
  db: GroveStore;
  runs: Pick<GroveRunService, 'retryLeaf' | 'cancelLeaf' | 'settleClaim'>;
  deletion: Pick<GroveDeletionService, 'deleteLeaf'>;
}

const idOf = (req: Request): string => String(req.params.id ?? '');

const userOf = (req: Request): { id: string } =>
  (req as unknown as { user: { id: string } }).user;

export function leavesRouter(deps: LeavesRouterDeps): Router {
  const router = Router();

  const workedLeaf = async (req: Request): Promise<{ ownerId: string; leaf: Leaf } | { status: 403 | 404; error: string }> => {
    const reached = await reachIn(deps.db, req, { leaf: idOf(req) }, PROJECT_ASKS.workBoard,'Leaf not found');
    if ('status' in reached) return reached;
    const leaf = (await deps.db.getLeaves()).find((held) => held.id === idOf(req) && held.ownerId === reached.ownerId);
    return leaf ? { ownerId: reached.ownerId, leaf } : { status: 404, error: 'Leaf not found' };
  };

  router.get('/', asyncRoute(async (req, res) => {
    const { leaves } = groveSeenBy(principalFrom(req), { projects: await deps.db.getProjects(), trees: await deps.db.getTrees(), branches: await deps.db.getBranches(), leaves: await deps.db.getLeaves() });
    const branchId = req.query.branchId;
    res.json(typeof branchId === 'string' ? leaves.filter((leaf) => leaf.branchId === branchId) : leaves);
  }));

  router.post('/:id/retry', asyncRoute(async (req, res) => {
    const worked = await workedLeaf(req);
    if ('status' in worked) return res.status(worked.status).json({ error: worked.error });
    const { leaf, ownerId } = worked;
    const retried = await deps.runs.retryLeaf(ownerId, leaf);
    if (!retried.ok) return res.status(retried.status).json({ error: retried.error });
    res.json(retried.value);
  }));

  router.post('/:id/settle', asyncRoute(async (req, res) => {
    const worked = await workedLeaf(req);
    if ('status' in worked) return res.status(worked.status).json({ error: worked.error });
    const { leaf } = worked;
    const { verdict, note } = fieldsOf(req.body);
    if (verdict !== 'verified' && verdict !== 'failed') return res.status(400).json({ error: "verdict is 'verified' or 'failed'" });
    const settled = await deps.runs.settleClaim(leaf, verdict, trimmedText(note));
    if (!settled.ok) return res.status(settled.status).json({ error: settled.error });
    res.json(settled.value);
  }));

  router.post('/:id/cancel', asyncRoute(async (req, res) => {
    const worked = await workedLeaf(req);
    if ('status' in worked) return res.status(worked.status).json({ error: worked.error });
    const { leaf, ownerId } = worked;
    const cancelled = await deps.runs.cancelLeaf(ownerId, leaf);
    if (!cancelled.ok) return res.status(cancelled.status).json({ error: cancelled.error });
    res.json(cancelled.value);
  }));

  router.delete('/:id', asyncRoute(async (req, res) => {
    const outcome = await deps.deletion.deleteLeaf(userOf(req).id, idOf(req));
    if (!outcome.ok) return res.status(outcome.status).json({ error: outcome.error });
    res.json({ success: true, stoppedRun: outcome.value.stoppedRun, deleted: outcome.value.scope });
  }));

  return router;
}
