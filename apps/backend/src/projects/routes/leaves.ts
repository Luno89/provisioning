import { Router, type Request } from 'express';
import { asyncRoute, fieldsOf, ownedBy, principalFrom, trimmedText } from '../../platform/index.js';
import { groveSeenBy } from '../lib/grove-view.js';
import type { Leaf } from '../lib/leaves.js';
import type { ProjectsStore } from '../store.js';
import type { GroveRunService } from '../services/GroveRunService.js';
import type { GroveDeletionService } from '../services/GroveDeletionService.js';

export interface LeavesRouterDeps {
  db: Pick<ProjectsStore, 'getProjects' | 'getTrees' | 'getBranches' | 'getLeaves'>;
  runs: Pick<GroveRunService, 'retryLeaf' | 'cancelLeaf' | 'settleClaim'>;
  deletion: Pick<GroveDeletionService, 'deleteLeaf'>;
}

const idOf = (req: Request): string => String(req.params.id ?? '');

const userOf = (req: Request): { id: string } =>
  (req as unknown as { user: { id: string } }).user;

export function leavesRouter(deps: LeavesRouterDeps): Router {
  const router = Router();

  const ownedLeaf = async (req: Request): Promise<Leaf | undefined> =>
    ownedBy(await deps.db.getLeaves(), userOf(req).id).find((leaf) => leaf.id === idOf(req));

  router.get('/', asyncRoute(async (req, res) => {
    const { leaves } = groveSeenBy(principalFrom(req), { projects: await deps.db.getProjects(), trees: await deps.db.getTrees(), branches: await deps.db.getBranches(), leaves: await deps.db.getLeaves() });
    const branchId = req.query.branchId;
    res.json(typeof branchId === 'string' ? leaves.filter((leaf) => leaf.branchId === branchId) : leaves);
  }));

  router.post('/:id/retry', asyncRoute(async (req, res) => {
    const leaf = await ownedLeaf(req);
    if (!leaf) return res.status(404).json({ error: 'Leaf not found' });
    const retried = await deps.runs.retryLeaf(userOf(req).id, leaf);
    if (!retried.ok) return res.status(retried.status).json({ error: retried.error });
    res.json(retried.value);
  }));

  router.post('/:id/settle', asyncRoute(async (req, res) => {
    const leaf = await ownedLeaf(req);
    if (!leaf) return res.status(404).json({ error: 'Leaf not found' });
    const { verdict, note } = fieldsOf(req.body);
    if (verdict !== 'verified' && verdict !== 'failed') return res.status(400).json({ error: "verdict is 'verified' or 'failed'" });
    const settled = await deps.runs.settleClaim(leaf, verdict, trimmedText(note));
    if (!settled.ok) return res.status(settled.status).json({ error: settled.error });
    res.json(settled.value);
  }));

  router.post('/:id/cancel', asyncRoute(async (req, res) => {
    const leaf = await ownedLeaf(req);
    if (!leaf) return res.status(404).json({ error: 'Leaf not found' });
    const cancelled = await deps.runs.cancelLeaf(userOf(req).id, leaf);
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
